// Mock data mode: invented customers, one per ticket scenario, and a client that answers the portal's
// permit, permit-list, PoD card and AD Police lookups from them instead of the TAMM (dev) APIs.
// Every identifier, name, plate and ticket here is made up (784000000000xxx, PSMCD-000000xxx, 9xxxx plates).
// Dates are computed from "today" on every lookup, so an expired card stays expired.
import { TammError, normalizeEmiratesId, plateQuery } from '../poc-rules/tamm-client.mjs';
import { vehicleChangeLimit } from './sample-rules.mjs';

const dayMs = 86_400_000;
const zha = 'Zayed Authority customer service', qMobility = 'Q-Mobility', customer = 'Reply to the customer directly', tech = 'TAMM / API technical team';
/** Days from today used by the scenarios. */
const expiredDays = -30, longValidDays = 400, permitValidDays = 200, approvalLeftDays = 120, replacedPermitDays = 40;

/** A date `days` from today (UTC), as YYYY-MM-DD. */
export function mockDate(days, now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * dayMs).toISOString().slice(0, 10);
}

/** The made-up identity of scenario customer `n`: Emirates ID, application number, plate and contact details. */
function identity(n) {
  const nnn = String(n).padStart(3, '0');
  return { emiratesId: `784000000000${nnn}`, applicationNumber: `PSMCD-000000${nnn}`, plateNumber: `90${nnn}`,
    name: `TEST CUSTOMER ${nnn}`, mobile: `0500000${nnn}`, email: `customer${nnn}@example.test` };
}

function vehicleDetail(id, day) {
  return { plateNumber: id.plateNumber, plateSource: '1', plateColor: '1', plateKind: '1', vehicleNameEn: 'TEST SEDAN', vehicleNameAr: 'TEST SEDAN',
    ownerEmiratesId: id.emiratesId, ownerNameEn: id.name, chassisNumber: `TESTCHASSIS0000${id.plateNumber}`, vehicleLicenseExpiryDate: day(longValidDays), isRelativeVehicle: false };
}

/** A permit request (getParkingPermitRequest data) for customer `id`, with the scenario's changes. */
function permitRequest(id, day, changes = {}) {
  return { zhoApplicationId: id.applicationNumber, serviceId: 1, serviceNameEn: 'People of Determination Parking Permit', requestTypeId: 1,
    requestStatusNameEn: 'Approved', permitStartDate: day(permitValidDays - 365), permitEndDate: day(permitValidDays), approvalEndDate: day(longValidDays),
    itcReferenceNumber: '', editCount: 0, requestorEmiratesId: id.emiratesId, requestorFullNameEn: id.name, requestorMobileNumber: id.mobile, requestorEmail: id.email,
    beneficiaryEmiratesId: id.emiratesId, beneficiaryFullNameEn: id.name, beneficiaryMobileNumber: id.mobile, beneficiaryEmail: id.email,
    addressEn: 'Test Street 1, Test District, Abu Dhabi', vehicleDetails: [vehicleDetail(id, day)], ...changes };
}

/** An entry of the permit list (parkingPermitLandingPage data). */
function activePermit(id, request, changes = {}) {
  return { zhoApplicationId: id.applicationNumber, beneficiaryEmiratesId: id.emiratesId, beneficiaryFullNameEn: id.name, serviceNameEn: request.serviceNameEn,
    expiryDate: request.permitEndDate, approvalEndDate: request.approvalEndDate, editCount: request.editCount, isRenewable: 'false', isEditable: 'true', isRequestOpen: false, ...changes };
}

function podCard(id, expiryDate) {
  return { podCardNo: `POD-TEST-${id.plateNumber}`, fullNameEn: id.name, expiryDate, gender: 'M', mobileNo: id.mobile, email: id.email };
}

/** An AD Police platecombination record for a vehicle registered to customer `id`. */
function registeredVehicle(id, day) {
  return { emiratesIdNumber: id.emiratesId, ownerEnglishName: id.name, plateNumber: id.plateNumber, vehicleLicenseEndDate: day(longValidDays),
    plateColor: { plateColorCode: '1', plateColorEnglishDescription: 'FIRST CATEGORY' }, plateKind: { plateKindCode: '1', plateKindEnglishDescription: 'PRIVATE' },
    plateSource: { plateSourceCode: '1', plateSourceEnglishDescription: 'ABU DHABI' }, vehicleModel: { vehicleModelEnglishDescription: 'TEST MAKE' } };
}

/** A customer with a permit request, a valid PoD card and a registered vehicle; scenarios change parts of it. */
function standardCustomer(n, day, { request: requestChanges = {}, permits, pod, vehicles } = {}) {
  const id = identity(n), request = permitRequest(id, day, requestChanges);
  return { ...id, request, permits: permits ? permits(id, request) : [activePermit(id, request)], pod: pod === undefined ? podCard(id, day(longValidDays)) : pod,
    vehicles: { [id.plateNumber]: registeredVehicle(id, day), ...(vehicles ?? {}) } };
}

const plateText = (plateNumber) => `plateNumber: ${plateNumber} plateSourceCode: 1 plateColorCode: 1 plateKindCode: 1`;

/**
 * The scenarios, built for `now`. Each has a sample ticket, the customer the mock lookups answer from,
 * and the outcome the sample rules should give: the team and a phrase of the reply.
 */
export function mockScenarios(now = new Date()) {
  const day = (days) => mockDate(days, now);
  return [
    { id: 'pod-expired', title: 'PoD card expired', summary: 'PoD card expired 30 days ago, so the customer cannot apply for a parking permit.',
      customer: { ...identity(101), request: null, permits: [], pod: podCard(identity(101), day(expiredDays)), vehicles: {} },
      ticket: 'Customer is unable to apply for a People of Determination parking permit. The application stops at the PoD card check. Emirates ID 784000000000101.',
      expect: { team: zha, replyIncludes: 'must renew the PoD card first' } },
    { id: 'permit-expired', title: 'Permit expired, PoD card valid', summary: 'The permit ended 20 days ago; the PoD card is valid, so the customer can renew.',
      customer: standardCustomer(102, day, { request: { permitStartDate: day(-385), permitEndDate: day(-20) }, permits: () => [] }),
      ticket: 'Customer wants to renew the parking permit, it expired last month. Application PSMCD-000000102.',
      expect: { team: customer, replyIncludes: 'apply for the permit renewal' } },
    { id: 'renewal-too-early', title: 'Permit valid, renewal not open yet', summary: `The permit is valid for ${permitValidDays} more days, so renewal is not available yet.`,
      customer: standardCustomer(103, day),
      ticket: 'Customer cannot renew the parking permit, the renew option is not showing in TAMM. Application PSMCD-000000103.',
      expect: { team: zha, replyIncludes: 'not eligible to apply for the renewal' } },
    { id: 'vehicle-limit', title: 'Vehicle change limit reached', summary: `The permit already has ${vehicleChangeLimit} vehicle changes this year.`,
      customer: standardCustomer(104, day, { request: { editCount: vehicleChangeLimit, approvalEndDate: day(approvalLeftDays) }, permits: (id, request) => [activePermit(id, request, { isEditable: 'false' })] }),
      ticket: 'Customer cannot change the vehicle on the parking permit, TAMM says the limit is reached. Application PSMCD-000000104.',
      expect: { team: zha, replyIncludes: 'exceeded the maximum number of allowed vehicle replacement requests' } },
    { id: 'itc-reference', title: 'Permit pushed to Q-Mobility (ITC reference)', summary: 'The permit is not in the active list and has a Q-Mobility (ITC) reference.',
      customer: standardCustomer(105, day, { request: { itcReferenceNumber: '0-0000000105' }, permits: () => [] }),
      ticket: 'Customer cannot download the parking permit document, it is not in the TAMM locker. Application PSMCD-000000105.',
      expect: { team: qMobility, replyIncludes: 'reference number 0-0000000105' } },
    { id: 'waiting-payment', title: 'Application waiting for payment', summary: 'The application was approved but the fee has not been paid.',
      customer: standardCustomer(106, day, { request: { requestStatusNameEn: 'Waiting for payment', paymentLink: 'https://payment.example.test/checkout?order=TEST000106', permitStartDate: '', permitEndDate: '' }, permits: (id, request) => [activePermit(id, request, { isRequestOpen: true })] }),
      ticket: 'Customer applied for a parking permit two weeks ago and it has not been issued yet. Application PSMCD-000000106.',
      expect: { team: zha, replyIncludes: 'https://payment.example.test/checkout?order=TEST000106' } },
    { id: 'details-missing', title: 'Address or contact details missing', summary: 'The application has no address and no beneficiary mobile number.',
      customer: standardCustomer(107, day, { request: { requestStatusNameEn: 'Returned to customer', addressEn: '', beneficiaryMobileNumber: '' } }),
      ticket: 'Customer says the parking permit application was returned to them and they do not know what to change. Application PSMCD-000000107.',
      expect: { team: customer, replyIncludes: 'update your address and mobile number' } },
    { id: 'vehicle-not-found', title: 'Vehicle not found for the applicant', summary: 'AD Police finds no vehicle for the plate the customer entered (code 404).',
      customer: standardCustomer(108, day, { vehicles: { 90818: null } }),
      ticket: `Customer cannot add a new vehicle to the parking permit, TAMM says the vehicle is not found. Application PSMCD-000000108. ${plateText(90818)}`,
      expect: { team: customer, replyIncludes: 'vehicle registration document' } },
    { id: 'replaced-application', title: 'Ticket names an old application', summary: 'The ticket application was replaced by a newer one for the same service; that permit is valid, so renewal is not open yet.',
      customer: standardCustomer(111, day, { request: { permitEndDate: day(replacedPermitDays) }, permits: (id, request) => [activePermit({ ...id, applicationNumber: 'PSMCD-000000211' }, request, { approvalEndDate: day(longValidDays) })] }),
      ticket: 'Customer is unable to renew the parking permit. Application PSMCD-000000111.',
      expect: { team: zha, replyIncludes: 'not eligible to apply for the renewal' } },
    { id: 'lookup-error', title: 'Permit service error', summary: 'Every lookup for this customer fails with an upstream error.',
      customer: { ...identity(109), fail: true },
      ticket: 'Customer gets an error page in TAMM when opening the parking permit application. Application PSMCD-000000109, Emirates ID 784000000000109.',
      expect: { team: tech, replyIncludes: 'failed or returned nothing' } },
    { id: 'lookup-empty', title: 'Application not found', summary: 'The permit service has no record of the application number.',
      customer: { ...identity(110), request: null, permits: [], pod: null, vehicles: {} },
      ticket: 'Customer says the parking permit application has disappeared from TAMM. Application PSMCD-000000110.',
      expect: { team: tech, replyIncludes: 'failed or returned nothing' } },
  ];
}

const notFound = (descEn) => ({ success: false, code: 404, descEn });
const ok = (data) => ({ success: true, data });

/**
 * A client with the TAMM client's lookup methods, answering from the mock customers. Data is rebuilt for
 * today's date on every call. Unknown identifiers get the permit service's "not found" answers.
 */
export function createMockClient({ now = () => new Date() } = {}) {
  const customers = () => mockScenarios(now()).map((s) => s.customer);
  const byEid = (eid) => customers().find((c) => c.emiratesId === normalizeEmiratesId(String(eid ?? '')));
  const failIf = (c) => { if (c?.fail) throw new TammError('upstream-error', 500); };
  return {
    configured: true,
    mock: true,
    async permitRequest(applicationNumber) {
      const c = customers().find((x) => x.applicationNumber === String(applicationNumber).toUpperCase());
      failIf(c);
      return c?.request ? ok(c.request) : notFound('Application not found');
    },
    async landingPage(emiratesId) { const c = byEid(emiratesId); failIf(c); return ok(c?.permits ?? []); },
    async podDetails(emiratesId) { const c = byEid(emiratesId); failIf(c); return c?.pod ? ok(c.pod) : notFound('PoD card not found'); },
    async vehicleRegistration(query) {
      const plate = plateQuery(query);
      if (!plate) throw new TammError('invalid-plate');
      const vehicle = customers().map((c) => c.vehicles?.[plate.plateNumber]).find((v) => v !== undefined);
      return vehicle && plate.plateColorCode === vehicle.plateColor.plateColorCode ? ok(vehicle) : notFound('Vehicle not found');
    },
  };
}

/** What the browser shows for each scenario (no lookup data). */
export function scenarioList(now = new Date()) {
  return mockScenarios(now).map(({ id, title, summary, ticket, expect }) => ({ id, title, summary, ticket, expect }));
}
