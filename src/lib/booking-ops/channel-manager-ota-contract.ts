/**
 * Shared OTA contract-validation rules for ASI Channel Manager adapters.
 *
 * This is not a second channel manager. Every quota adapter still implements
 * `ChannelManagerLiveCoreAdapter`. These rules stop an adapter and its
 * simulator from mutually confirming an invented payload.
 */
export const ASI_OTA_CONTRACT_VALIDATION_RULES = {
  specProvenanceRequired: true,
  independentSchemaValidation: true,
  fixturesFromOfficialSpecNotAdapter: true,
  negativeRejectedPayloadTestsRequired: true,
  bulkAvailabilityDangerTestsRequired: true,
  simulatorIsNotSchemaOracle: true,
  noInventedMethodsOrFields: true,
  liveWritesRemainDisabledUntilAdmission: true,
} as const;

export type AsiOtaContractValidationRule = keyof typeof ASI_OTA_CONTRACT_VALIDATION_RULES;

export type OtaAdapterSpecProvenance = {
  candidateId: string;
  specTitle: string;
  specVersion: string;
  openapi: string;
  origin: string;
  obtainedAt: string;
  sha256: string;
  officialPrimaryAvailable: boolean;
  credibilityLimitation: string | null;
  schemaValidatorIndependentFromAdapter: true;
  fixturesIndependentFromAdapter: true;
};

export const OTA_CONTRACT_EVIDENCE_INCOMPLETE_CODE = 'ota_contract_evidence_incomplete';

function fail(message: string): never {
  throw Object.assign(new Error(message), { code: OTA_CONTRACT_EVIDENCE_INCOMPLETE_CODE });
}

export function assertOtaAdapterContractEvidence(evidence: OtaAdapterSpecProvenance): void {
  if (!evidence.candidateId.trim()) fail('OTA adapter contract evidence needs candidateId.');
  if (!evidence.specTitle.trim() || !evidence.specVersion.trim() || !evidence.openapi.trim()) {
    fail(`OTA adapter ${evidence.candidateId}: spec title, version and OpenAPI dialect are required.`);
  }
  if (!/^[a-f0-9]{64}$/.test(evidence.sha256)) {
    fail(`OTA adapter ${evidence.candidateId}: spec SHA-256 must be 64 hex chars.`);
  }
  if (!evidence.origin.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(evidence.obtainedAt)) {
    fail(`OTA adapter ${evidence.candidateId}: origin and obtainedAt (YYYY-MM-DD) are required.`);
  }
  if (evidence.schemaValidatorIndependentFromAdapter !== true || evidence.fixturesIndependentFromAdapter !== true) {
    fail(`OTA adapter ${evidence.candidateId}: schema validator and fixtures must be independent of the adapter.`);
  }
  if (!evidence.officialPrimaryAvailable && !evidence.credibilityLimitation) {
    fail(`OTA adapter ${evidence.candidateId}: mirror specs must declare a credibility limitation.`);
  }
}

export function listOtaContractValidationRules(): AsiOtaContractValidationRule[] {
  return Object.keys(ASI_OTA_CONTRACT_VALIDATION_RULES) as AsiOtaContractValidationRule[];
}
