/** Raw JSON from the permit service; the portal doesn't assume a fixed schema. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type Settled = { data: Json } | { error: string };

/** One vehicle on a permit and its AD Police registration (plate-combination lookup). */
export interface VehicleRegistration {
  plateNumber: string;
  plateSourceCode?: string;
  plateKindCode?: string;
  plateColorCode?: string;
  trafficNumber: string | null;
  /** Null when the vehicle's plate details were incomplete, so AD Police wasn't asked. */
  registration: Settled | null;
}

export interface Permit {
  zhoApplicationId: string;
  beneficiaryEmiratesId: string | null;
  /** The landing-page entry; null when the permit was fetched by application ID. */
  summary: Json;
  details: Settled;
  /** The permit's vehicles with their AD Police registration. */
  vehicles?: VehicleRegistration[];
}

export interface PermitLookupResult {
  emiratesId: string;
  landing: Json;
  permits: Permit[];
  pod: Record<string, Settled>;
}

/** An application ID from the issue: its request details, then the beneficiary's PoD details. */
export interface ApplicationLookupResult {
  applicationId: string;
  permit: Permit;
  pod: Record<string, Settled>;
}

export interface ApplicationLookup {
  applicationId: string;
  /** "pattern" when the ID matched the usual format, "ai" when the local model found it (and it was confirmed in the text). */
  source?: "pattern" | "ai";
  result?: ApplicationLookupResult;
  error?: string;
  code?: string;
}

export interface IssueLookupResponse {
  /** Emirates IDs found in the issue; the first three are looked up. */
  found: number;
  lookups: IssueLookup[];
  /** Application IDs found; up to three not already covered by an Emirates ID lookup are looked up. */
  applicationsFound: number;
  applications: ApplicationLookup[];
  /** Vehicles whose plate combination was written in the issue, with their AD Police registration. */
  vehicles?: VehicleRegistration[];
  /** Whether the local model also checked the issue for application IDs. */
  aiCheck?: "used" | "unavailable" | "skipped";
}

export type IssueLookupOutcome = IssueLookupResponse | { lookupError: string };

export interface IssueLookup {
  emiratesId: string;
  result?: PermitLookupResult;
  /** Safe message when the lookup for this ID failed. */
  error?: string;
  code?: string;
}

export interface PermitApi {
  /** Looks up the Emirates IDs and application IDs written in the issue text (up to three of each). */
  lookupIssue(issue: string, options?: { useAi?: boolean }): Promise<IssueLookupResponse>;
}
