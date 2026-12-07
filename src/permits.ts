/** Raw JSON from the permit service; the portal doesn't assume a fixed schema. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type Settled = { data: Json } | { error: string };

export interface PermitLookupResult {
  emiratesId: string;
  landing: Json;
  permits: { zhoApplicationId: string; beneficiaryEmiratesId: string | null; summary: Json; details: Settled }[];
  pod: Record<string, Settled>;
}

export interface IssueLookup {
  emiratesId: string;
  result?: PermitLookupResult;
  /** Safe message when the lookup for this ID failed. */
  error?: string;
  code?: string;
}

export interface PermitApi {
  /** Looks up every Emirates ID written in the issue text (up to three). */
  lookupIssue(issue: string): Promise<{ found: number; lookups: IssueLookup[] }>;
}
