// Fact catalog for the rule editor's pickers: fact path, label and an example value.
// Examples are shown in full (they stay in the gitignored .local-data); exampleOf masks them for the local model.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mask } from './lookups.mjs';

const defaults = ['request.serviceId', 'request.serviceNameEn', 'request.permitStartDate', 'request.permitEndDate', 'request.approvalEndDate', 'request.itcReferenceNumber', 'request.requestTypeId', 'permit.inActiveList', 'permit.isRenewable', 'permit.isEditable', 'permit.expiryDate', 'pod.expiryDate', 'pod.podCardNo', 'vehicle.found', 'vehicle.errorCode', 'vehicle.foundUnderOtherCategory', 'vehicle.vehicleLicenseEndDate', 'vehicle.plateColor.plateColorEnglishDescription'];
const maxExampleChars = 80;
const label = (f) => f.replace(/^\w+\./, '').replace(/([A-Z])/g, ' $1').replace(/\./g, ' / ').replace(/^./, (x) => x.toUpperCase());

/** An example as sent to the local model: personal fields masked to their last 4 characters, Emirates IDs masked anywhere. */
export function exampleOf(fact, value) {
  const key = String(fact).split('.').filter((part) => !/^\d+$/.test(part)).pop() ?? '';
  const shown = mask(value, key);
  return String(shown).replace(/784\d{12}/g, '••••').slice(0, maxExampleChars);
}

export function createCatalog(dir) {
  const file = join(dir, 'catalog.json');
  const stored = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : defaults.map((fact) => ({ fact, label: label(fact), example: '' }));
  let items = stored;
  const save = () => writeFileSync(file, JSON.stringify(items, null, 2));
  save();
  return {
    all: () => items,
    has: (fact) => items.some((x) => x.fact === fact),
    learn(facts) {
      let dirty = false;
      for (const [fact, value] of Object.entries(facts)) {
        if (fact.startsWith('lookup.') || value === undefined || value === null) continue;
        const example = String(value).slice(0, maxExampleChars);
        const index = items.findIndex((x) => x.fact === fact);
        if (index < 0) items = [...items, { fact, label: label(fact), example }];
        // Examples saved masked by earlier versions are replaced with the full value.
        else if ((!items[index].example || items[index].example.includes('•')) && example && example !== items[index].example) items = items.map((x, i) => (i === index ? { ...x, example } : x));
        else continue;
        dirty = true;
      }
      if (dirty) save();
    },
  };
}
