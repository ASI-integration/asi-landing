import type { LocationDecision } from './location-decision-contract';
import type { LocationAnalysis, ScoreBand } from './types';
import type { VziV2Result, VziV2Completeness } from './vzi-v2-core.mjs';
import {
  inferPublicScoreConfidence,
  publicScoreLabelRuForConfidence,
  publicScoreNumericRange,
  type PublicScoreConfidence,
} from './location-evidence-anchor';

/** VZI is a separate overnight-demand index, not the legacy investment suitability score. */
export interface VziV2PublicPresentation {
  status: 'published' | 'interval' | 'insufficient_data';
  score: number | null;
  interval: { low: number; high: number } | null;
  labelRu: string;
  explanationRu: string;
}

export function unavailableVziV2Public(): VziV2PublicPresentation {
  return {
    status: 'insufficient_data',
    score: null,
    interval: null,
    labelRu: 'Устойчивый спрос: недостаточно данных',
    explanationRu: 'Недостаточно подтверждённых данных о спросе на ночёвки. Это не означает, что спрос отсутствует.',
  };
}

export function projectVziV2Public(result: VziV2Result, incomplete = false): VziV2PublicPresentation {
  const valid = (value: number | null | undefined): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
  const interval = result.vziInterval;
  const insufficient = incomplete || result.status === 'insufficient_data' || !valid(result.vzi)
    || (result.status === 'interval' && (!interval || !valid(interval.low) || !valid(interval.high) || interval.low > interval.high));
  if (insufficient) return unavailableVziV2Public();
  const ranged = result.status === 'interval';
  const labelRu = ranged ? `Устойчивый спрос: ${interval!.low}–${interval!.high}% (предварительно)` : `Устойчивый спрос: ${result.vzi}% (предварительно)`;
  const explanationRu = [
    'Оценка устойчивого спроса на ночёвки учитывает деловые, регулярные и необходимые поездки.',
    `Модельный вклад сезонности: ${result.seasonal.index} из 100, отдельно от устойчивого спроса.`,
    'Это оценка по геоданным, а не измеренная загрузка или гарантированный доход.',
  ].join(' ');
  return {
    status: ranged ? 'interval' : 'published',
    score: ranged ? null : result.vzi,
    interval: ranged ? { ...interval! } : null,
    labelRu,
    explanationRu,
  };
}

/** One map source is partial coverage. Client coordinates alone are not verified geocoding. */
export function vziV2MapCompleteness(args: {
  elementsCount: number; hadProviderFailure: boolean; usedFallbackQuery?: boolean; verifiedAddress?: boolean;
}): VziV2Completeness {
  return {
    sources: args.elementsCount > 0 && !args.hadProviderFailure && !args.usedFallbackQuery ? 0.5 : 0,
    allowlist: 0,
    geocode: args.verifiedAddress ? 1 : 0.5,
  };
}

/** Remove raw research diagnostics from public responses and keep only the canonical projection. */
export function withPublicVziV2(analysis: LocationAnalysis): LocationAnalysis {
  const { vziV2, seasonalBeachCandidate: _oldBeach, ...safe } = analysis;
  const incomplete=Boolean(analysis.analysisIntegrity?.analysisIncomplete||analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData);
  const beach=!incomplete&&vziV2?.status!=='insufficient_data'?vziV2?.objects.filter(o=>o.category==='beach_coast'&&Number.isFinite(o.d_geo)&&o.d_geo>=0).sort((a,b)=>a.d_geo-b.d_geo)[0]:undefined;
  return { ...safe, ...(beach?{seasonalBeachCandidate:{source:'osm_natural_beach' as const,distanceM:Math.round(beach.d_geo)}}:{}), vziV2Public: vziV2 ? projectVziV2Public(vziV2,incomplete) : unavailableVziV2Public() };
}

export function resolveVziV2Public(
  analysis?: Partial<LocationAnalysis> | null,
  decision?: LocationDecision | null,
): VziV2PublicPresentation | null {
  const incomplete = Boolean(analysis?.analysisIntegrity?.analysisIncomplete
    || analysis?.analysisIntegrity?.scoreBlockedDueToIncompleteData
    || decision?.dataIntegrity?.analysisIncomplete
    || decision?.dataIntegrity?.scoreBlockedDueToIncompleteData);
  const projected = decision?.vziV2Public ?? analysis?.vziV2Public
    ?? (analysis?.vziV2 ? projectVziV2Public(analysis.vziV2, incomplete) : null);
  if (!projected) return null;
  if (incomplete || projected.status === 'insufficient_data') return unavailableVziV2Public();
  // Cached pre-change responses may still carry the retired public label.
  // Never publish the internal acronym again through the web score resolver.
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100;
  const interval = projected.interval;
  const ranged = projected.status === 'interval';
  if (ranged ? !interval || !valid(interval.low) || !valid(interval.high) || interval.low > interval.high : projected.status !== 'published' || !valid(projected.score)) return unavailableVziV2Public();
  return {
    ...projected,
    labelRu: ranged ? `Устойчивый спрос: ${interval!.low}–${interval!.high}% (предварительно)` : `Устойчивый спрос: ${projected.score}% (предварительно)`,
    explanationRu: projected.explanationRu.includes('ВЗИ')
      ? 'Оценка устойчивого спроса на ночёвки по имеющимся геоданным. Это не измеренная загрузка и не гарантированный доход.'
      : projected.explanationRu,
  };
}

/** Single public headline number: frozen trace outcome wired to `locationScore.location_score` when trace exists. */
export function publicLocationScore(analysis: LocationAnalysis): number {
  const trace = analysis.scoringTrace;
  if (trace && Number.isFinite(trace.finalScore)) return trace.finalScore;
  return analysis.locationScore?.location_score ?? 0;
}

/** Thresholds aligned with historic evergreen bands — applied to public headline, not internal evergreen feature. */
export function scoreBandFromPublicScore(score: number): ScoreBand {
  if (score >= 70) return 'strong';
  if (score >= 45) return 'medium';
  if (score > 0) return 'weak';
  return 'none';
}

export interface PublicScoreRange {
  low: number;
  high: number;
  label: string;
  labelRu: string;
}

export type { PublicScoreConfidence };

export function publicScoreRange(
  score: number | null | undefined,
  options?: { confidence?: PublicScoreConfidence },
): PublicScoreRange | null {
  const confidence = options?.confidence ?? 'sufficient';
  if (confidence !== 'sufficient') {
    return {
      low: 0,
      high: 0,
      label: '',
      labelRu: publicScoreLabelRuForConfidence(confidence, score ?? null),
    };
  }
  const numeric = publicScoreNumericRange(score);
  if (!numeric) return null;
  if (typeof score === 'number' && score < 30) {
    return {
      low: 0,
      high: 0,
      label: '',
      labelRu: 'Предварительный вывод: есть факторы спроса',
    };
  }
  return numeric;
}

export function publicScorePresentationFromDecision(
  decision: LocationDecision | null,
  scoreOverride?: number | null,
): PublicScoreRange | null {
  if (!decision) return publicScoreRange(scoreOverride ?? null);
  const vzi = resolveVziV2Public(null, decision);
  if (vzi) return {
    low: vzi.interval?.low ?? vzi.score ?? 0,
    high: vzi.interval?.high ?? vzi.score ?? 0,
    label: '',
    labelRu: vzi.labelRu,
  };
  const summary = decision.publicSummary;
  if (summary?.publicScoreLabelRu) {
    return {
      low: 0,
      high: 0,
      label: '',
      labelRu: summary.publicScoreLabelRu,
    };
  }
  const score =
    scoreOverride ??
    summary?.finalScore ??
    decision.finalScore ??
    decision.uiProjection?.publicScore ??
    null;
  const confidence =
    summary?.publicScoreConfidence ??
    inferPublicScoreConfidence({
      score: typeof score === 'number' ? score : null,
      partialCartographicPreview: Boolean(summary?.presentationDiagnostics?.partialCartographicPreview),
      analysisIncomplete: decision.dataIntegrity?.analysisIncomplete,
      scoreBlockedDueToIncompleteData: decision.dataIntegrity?.scoreBlockedDueToIncompleteData,
      cityLevelStrategicOnly: Boolean(summary?.presentationDiagnostics?.cityLevelStrategicAnchorOnly),
      strictPublicDriverCount: summary?.publicDrivers.length ?? 0,
      classifiedMagnetCount: decision.rawObjectStats?.classifiedMagnetCount ?? 0,
    });
  return publicScoreRange(score, { confidence });
}
