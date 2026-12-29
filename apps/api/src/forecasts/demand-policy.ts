/**
 * Explicit boundary for unresolved demand-policy decisions.
 *
 * D-01 (demand date, status, quantity, cancellation and returns semantics),
 * historical cancellation treatment, ordered-vs-shipped quantity, returns
 * netting/date attribution and CLOSED reachability are owner decisions.
 * Until an owner approves a policy record, no numeric forecast may be claimed
 * as an approved business output. Read-only data-quality diagnostics remain
 * available and are clearly labelled as measurement-only facts.
 */
export const DEMAND_POLICY_STATUS = 'UNAPPROVED' as const;
export const DEMAND_DEFINITION_VERSION = 'UNAPPROVED' as const;
export const MEASUREMENT_DEFINITION_VERSION = 'MEASUREMENT_ONLY_V1_UNAPPROVED' as const;

/**
 * UI/diagnostic thresholds proposed in the blueprint (D-02/D-03). They are
 * intentionally isolated here and are not applied as an approved business rule
 * while policy approval is absent.
 */
export const PROPOSED_COVERAGE_THRESHOLDS = {
  minimumNumericCoverageDays: 28,
  mlEligibilityDays: 90,
  requiredMlWindows: 4,
  status: 'PROPOSED_UNAPPROVED',
} as const;

export const OPEN_DEMAND_DECISIONS = [
  {
    id: 'D-01',
    area: 'DEMAND_DEFINITION',
    question: 'Demand date source, status filter, quantity (ordered vs shipped), cancellation treatment and returns policy.',
    status: 'OPEN',
  },
  {
    id: 'D-02',
    area: 'COVERAGE_THRESHOLDS',
    question: 'Minimum continuous coverage for numeric forecasts and zero-demand handling.',
    status: 'OPEN',
  },
  {
    id: 'D-03',
    area: 'BACKTEST_AND_ML_RULE',
    question: 'Backtest windows, ML adoption rule and sparse-demand handling.',
    status: 'OPEN',
  },
  {
    id: 'D-05',
    area: 'RETURNS_AND_LEAD_TIME',
    question: 'Returns matching/netting semantics and observed lead-time assumptions.',
    status: 'OPEN',
  },
] as const;

export type DemandPolicyBoundary = {
  approved: false;
  numericForecastAvailable: false;
  definitionVersion: typeof DEMAND_DEFINITION_VERSION;
  measurementDefinitionVersion: typeof MEASUREMENT_DEFINITION_VERSION;
  reason: 'DEMAND_POLICY_NOT_APPROVED';
  openDecisions: typeof OPEN_DEMAND_DECISIONS;
  message: string;
};

export function getUnapprovedDemandPolicyBoundary(): DemandPolicyBoundary {
  return {
    approved: false,
    numericForecastAvailable: false,
    definitionVersion: DEMAND_DEFINITION_VERSION,
    measurementDefinitionVersion: MEASUREMENT_DEFINITION_VERSION,
    reason: 'DEMAND_POLICY_NOT_APPROVED',
    openDecisions: OPEN_DEMAND_DECISIONS,
    message:
      'Numeric demand forecasts are unavailable until owner decisions D-01, D-02, D-03 and D-05 are approved. ' +
      'This response contains measurement-only data-quality and coverage diagnostics and does not select a demand policy.',
  };
}
