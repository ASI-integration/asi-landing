export type VziV2Completeness = { sources: number; allowlist: number; geocode: number };
export type VziV2Object = {
  id?: string; name: string; category: string; d_geo: number;
  S?: number; Sig?: number; L?: number; Y?: number; R?: number;
  d_walk?: number; d_transit_s?: number; confidence?: number; overlapFactor?: number;
};
export type VziV2Ring = 1 | 3 | 5 | 10 | 'beyond';
export type VziV2Result = {
  contract: { mode: 'shadow'; publicScoring: false; coefficientsStatus: string };
  vzi: number | null;
  vzi_raw: number;
  status: 'published' | 'interval' | 'insufficient_data';
  vziInterval: { low: number; high: number } | null;
  completeness: VziV2Completeness & { C: number; status: string };
  seasonal: { raw: number; index: number; note: string };
  corporateRepeat: { raw: number; index: number; note: string };
  tourismAttractiveness: { raw: number; index: number; note: string };
  rings: Record<VziV2Ring, string[]> & { uniqueContributionSum: number; rule: string };
  objects: Array<{
    id: string; name: string; category: string; demandClass: string; ring: VziV2Ring;
    d_geo: number; contribution: number; seasonalResidual: number; shareOfRaw: number;
    trace: { W: number; S: number; Sig: number; L: number; Y: number; R: number; decay: number; confidence: number };
  }>;
};
type Coefficient = { id: string; W: number; L: number; Y: number; R: number; D0_m: number; p: number; Rmax_m: number; demandClass: string };
export function scoreLocation(
  input: { objects: VziV2Object[]; completeness: VziV2Completeness },
  coefficients: { byId: ReadonlyMap<string, Coefficient>; publication: object },
): VziV2Result;
