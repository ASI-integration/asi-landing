import { validatePublicOsmLocation } from '@/lib/location/spatial-validation-osm';
import { NextRequest, NextResponse } from 'next/server';
import {
  fetchOsmData,
  buildAnalysis,
  applyLocationDataIntegrityGate,
  cacheEntryPassesDataIntegrity,
  cloneAnalysisForResidentialDemoPatch,
  applyResidentialDemoPresentationToAnalysis,
  attachLocationDecisionToAnalysis,
  buildLocationStandaloneReport,
  buildLocationReportPermalink,
} from '@/lib/location';
import type { OSMElement } from '@/lib/location';
import { patchLegacyLocationAnalysis } from '@/lib/location/foot-traffic';
import { unavailableVziV2Public, vziV2MapCompleteness, withPublicVziV2 } from '@/lib/location/location-score-public';
import { cacheGet, cacheSet, cacheEvictCoord } from '@/lib/location/cache';
import {
  isKorzunDiagnosticCoords,
  logKorzunPipelineDiagnostics,
} from '@/lib/location/korzun-pipeline-diagnostics';
import { metaWarningsIndicatePartialCartography } from '@/lib/location/location-demo-partial-warnings';
import { resolveLocationDemoPublicScoreState } from '@/lib/location/location-demo-public-score-state';
import {
  buildH3DiagnosticsForAnalysis,
  buildH3MagnetDensitySummaryForAnalysis,
  buildH3TerritoryIntelligenceForAnalysis,
} from '@/lib/location/h3';
import { buildTerritorialScoringSignalsForAnalysis } from '@/lib/location/territorial-scoring-bridge';
import type { AnalysisMeta } from '@/lib/location/types';
import type { GeocodeResult } from '@/lib/location/providers/types';
import type { OverpassFetchDiagnostics } from '@/lib/location/overpass';
import { createStandaloneReport } from '@/lib/location/standalone-report-store';

export const dynamic = 'force-dynamic';
/** Allow slow Overpass batches on Vercel (default is often 10s). */
export const maxDuration = 60;

function parseOptionalInputAddress(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t || undefined;
}

/** Accepts structured forward-geocode payload from the client (same shape as {@link GeocodeResult}). */
function parseOptionalGeocodeResult(v: unknown): GeocodeResult | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.lat !== 'number' || typeof o.lon !== 'number') return undefined;
  if (!Number.isFinite(o.lat) || !Number.isFinite(o.lon)) return undefined;
  const s = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
  return {
    lat: o.lat,
    lon: o.lon,
    displayName: s(o.displayName),
    locality: s(o.locality),
    settlement: s(o.settlement),
    municipality: s(o.municipality),
    adminArea1: s(o.adminArea1),
    adminArea2: s(o.adminArea2),
  };
}

function sourceLabel(usedFallback: boolean | undefined): string {
  return usedFallback ? 'osm-overpass+fallback' : 'osm-overpass';
}

function mergeAnalysisIntegrityWarnings(
  meta: AnalysisMeta,
  analysis: Awaited<ReturnType<typeof buildAnalysis>>,
  locale: 'en' | 'ru',
): void {
  const reasons = analysis.analysisIntegrity?.reasons;
  if (!reasons?.length) return;
  const seen = new Set((meta.warnings ?? []).map(w => w.code));
  const extra: NonNullable<AnalysisMeta['warnings']> = [];
  const catalog: Record<string, { en: string; ru: string }> = {
    osm_empty_result: {
      en: 'OpenStreetMap returned no nearby objects for this point.',
      ru: 'OpenStreetMap не вернул объектов рядом с этой точкой.',
    },
    osm_sparse_result: {
      en: 'Urban map coverage looks too sparse to score this location reliably.',
      ru: 'Покрытие карты в городской зоне слишком бедное для уверенной оценки.',
    },
    analysis_incomplete: {
      en: 'The preview could not be completed with available map data.',
      ru: 'Предпросмотр не удалось завершить по доступным данным карты.',
    },
    score_blocked_due_to_incomplete_data: {
      en: 'Headline score withheld because map signals were incomplete.',
      ru: 'Итоговый индекс скрыт: данные карты были неполными.',
    },
  };
  for (const code of reasons) {
    if (seen.has(code as NonNullable<AnalysisMeta['warnings']>[number]['code'])) continue;
    const row = catalog[code];
    if (!row) continue;
    seen.add(code as NonNullable<AnalysisMeta['warnings']>[number]['code']);
    extra.push({
      code: code as NonNullable<AnalysisMeta['warnings']>[number]['code'],
      message: locale === 'ru' ? row.ru : row.en,
    });
  }
  meta.warnings = [...(meta.warnings ?? []), ...extra];
}

function attachIntegrityMeta(meta: AnalysisMeta, analysis: Awaited<ReturnType<typeof buildAnalysis>>): void {
  meta.analysisIncomplete = !!analysis.analysisIntegrity?.analysisIncomplete;
  meta.scoreBlockedDueToIncompleteData = !!analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData;
}

function attachPublicScoreStateMeta(
  meta: AnalysisMeta,
  analysis: Awaited<ReturnType<typeof buildAnalysis>>,
  mode: 'residential' | 'commercial',
): void {
  const state = resolveLocationDemoPublicScoreState({ meta, analysis, mode });
  meta.analysisUsableForPublicScore = state.analysisUsableForPublicScore;
  meta.reportCtaEligible = state.reportCtaEligible;
  meta.retryRecommended = state.retryRecommended;
  meta.noDataReason = state.noDataReason;
}

function attachOverpassDiagnosticsMeta(
  meta: AnalysisMeta,
  diagnostics: OverpassFetchDiagnostics | undefined,
): void {
  if (!diagnostics) return;
  meta.overpassAttemptCount = diagnostics.overpassAttemptCount;
  meta.overpassEndpoint = diagnostics.overpassEndpoint;
  meta.overpassQueryMode = diagnostics.overpassQueryMode;
  meta.overpassDurationMs = diagnostics.overpassDurationMs;
  meta.overpassFailureReason = diagnostics.overpassFailureReason;
  meta.overpassQuerySize = diagnostics.overpassQuerySize;
  meta.overpassQueryRadiusM = diagnostics.overpassQueryRadiusM;
  meta.overpassFallbackAttempted = diagnostics.overpassFallbackAttempted;
  meta.overpassFallbackSucceeded = diagnostics.overpassFallbackSucceeded;
  meta.fallbackPoiCount = diagnostics.fallbackPoiCount;
  meta.fallbackMedicalPoiCount = diagnostics.fallbackMedicalPoiCount;
  meta.overpassAttempts = diagnostics.overpassAttempts;
}

function buildWarnings(args: {
  elementsCount: number;
  usedFallbackQuery?: boolean;
  hadProviderFailure?: boolean;
  locale: 'en' | 'ru';
}): NonNullable<AnalysisMeta['warnings']> {
  const { elementsCount, usedFallbackQuery, hadProviderFailure, locale } = args;
  const warnings: NonNullable<AnalysisMeta['warnings']> = [];

  const usablePartialMsg =
    locale === 'ru'
      ? 'Предварительная оценка. Для точного расчёта нужен полный анализ карты.'
      : 'Some map data did not load in time. This is a preliminary estimate.';
  const noUsableResultMsg =
    locale === 'ru'
      ? 'Карта не успела загрузить данные для точного вывода. Повторите анализ.'
      : 'Map data did not load enough for a reliable result. Please retry the analysis.';

  if (hadProviderFailure) {
    if (elementsCount > 0) {
      warnings.push({ code: 'partial_result', message: usablePartialMsg });
    } else {
      warnings.push({
        code: 'overpass_timeout',
        message: noUsableResultMsg,
      });
    }
  } else if (usedFallbackQuery) {
    warnings.push({ code: 'partial_result', message: usablePartialMsg });
  }

  if (usedFallbackQuery) {
    warnings.push({
      code: 'osm_fallback_query',
      message: locale === 'ru'
        ? 'Часть запросов к карте выполнена в упрощённом режиме — детализация может быть ниже.'
        : 'Some map queries ran in simplified mode — detail may be lower.',
    });
  }

  // Heuristic "sparse" threshold: low object density means weaker confidence in magnets/competitors.
  if (elementsCount < 60) {
    warnings.push({
      code: 'osm_sparse',
      message: locale === 'ru'
        ? 'Мало объектов в OpenStreetMap рядом с адресом — выводы менее надёжны.'
        : 'Sparse OpenStreetMap coverage near this address — results are less reliable.',
    });
  }

  return warnings;
}

function confidenceFromSignals(args: {
  elementsCount: number;
  usedFallbackQuery?: boolean;
  hadProviderFailure?: boolean;
}): NonNullable<AnalysisMeta['confidence']> {
  const { elementsCount, usedFallbackQuery, hadProviderFailure } = args;
  if (hadProviderFailure) return 'low';
  if (elementsCount < 60) return 'low';
  if (usedFallbackQuery || elementsCount < 140) return 'medium';
  return 'high';
}

function withDemoSanityPayload(args: {
  analysis: Awaited<ReturnType<typeof buildAnalysis>>;
  elementsCount: number;
  meta: AnalysisMeta;
  locale: 'en' | 'ru';
  wantSpatial: boolean;
  lat: number;
  lon: number;
  osmElements?: readonly OSMElement[];
  inputAddress?: string;
  geocodeResult?: GeocodeResult;
}) {
  const { analysis, elementsCount, meta, locale, wantSpatial, lat, lon, osmElements, inputAddress, geocodeResult } =
    args;
  analysis.locationValidation = validatePublicOsmLocation({
    mode: wantSpatial ? 'commercial' : 'residential', lat, lon,
    address: inputAddress ?? geocodeResult?.displayName ?? '',
    elements: osmElements, observedAt: meta.updatedAt, now: new Date(),
    hadProviderFailure: !!analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData,
    usedFallbackQuery: meta.usedFallbackQuery, cached: meta.cached, source: meta.source,
  });
  const blocked = !!analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData;

  let analysisOut = analysis;
  let demoSanity: ReturnType<typeof applyResidentialDemoPresentationToAnalysis> = null;
  if (locale === 'ru' && !wantSpatial && !blocked) {
    analysisOut = cloneAnalysisForResidentialDemoPatch(analysis);
    demoSanity = applyResidentialDemoPresentationToAnalysis(analysisOut);
  }

  const analysisWithKernel = attachLocationDecisionToAnalysis(analysisOut, {
    inputAddress: (inputAddress ?? '').trim(),
    coordinates: { lat, lon },
    rawElements: osmElements,
    locale,
    partialCartographicPreview:
      metaWarningsIndicatePartialCartography(meta.warnings) ||
      Boolean(meta.scoreBlockedDueToIncompleteData) ||
      Boolean(meta.analysisIncomplete) ||
      Boolean(analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData) ||
      Boolean(analysis.analysisIntegrity?.analysisIncomplete),
    ...(geocodeResult ? { geocodeResult } : {}),
  });
  meta.h3Diagnostics = buildH3DiagnosticsForAnalysis({
    analysis: analysisWithKernel,
    lat,
    lon,
    context: {
      source: meta.source,
      rawObjectsCount: elementsCount,
      confidence: meta.confidence,
      usedFallbackQuery: meta.usedFallbackQuery,
    },
  });
  meta.h3MagnetDensity = buildH3MagnetDensitySummaryForAnalysis({
    analysis: analysisWithKernel,
    lat,
    lon,
  });
  meta.h3TerritoryIntelligence = buildH3TerritoryIntelligenceForAnalysis({
    analysis: analysisWithKernel,
    lat,
    lon,
  });
  meta.territorialScoringSignals =
    analysisWithKernel.territorialScoringSignals ??
    buildTerritorialScoringSignalsForAnalysis({
      analysis: analysisWithKernel,
      lat,
      lon,
    });
  attachPublicScoreStateMeta(meta, analysisWithKernel, wantSpatial ? 'commercial' : 'residential');

  const metaWithDemo = demoSanity ? { ...meta, demoSanity } : meta;
  return {
    analysis: analysisWithKernel,
    elementsCount,
    meta: metaWithDemo,
    ...(demoSanity ? {
      demoSanity,
      displayAudience: demoSanity.displayAudience,
      displayAudienceLabelRu: demoSanity.audienceLabelRu,
      displayVerdictLabelRu: demoSanity.verdictLabelRu,
    } : {}),
  };
}

async function withPersistedFreeReport(args: {
  payload: ReturnType<typeof withDemoSanityPayload>;
  locale: 'en' | 'ru';
  wantSpatial: boolean;
  inputAddress?: string;
  address: string;
  rawOsmElements?: readonly OSMElement[];
}): Promise<ReturnType<typeof withDemoSanityPayload>> {
  const { payload, locale, wantSpatial } = args;
  if (locale !== 'ru' || wantSpatial || !payload.meta.reportCtaEligible) return payload;

  try {
    const report = buildLocationStandaloneReport({
      address: args.address,
      inputAddress: args.inputAddress ?? args.address,
      ...(args.rawOsmElements ? { rawOsmElements: args.rawOsmElements } : {}),
      analysis: payload.analysis,
      verdict: payload.analysis.locationDecision?.publicSummary?.audienceVerdictRu
        ?? payload.analysis.conclusion
        ?? 'Предварительный вывод готов.',
      market: 'RU',
      reportMode: 'free',
    });
    const { reportId } = await createStandaloneReport({ locale, report });
    return {
      ...payload,
      meta: {
        ...payload.meta,
        reportId,
        permalink: buildLocationReportPermalink({ reportId, locale }),
      } as typeof payload.meta & { reportId: string; permalink: string },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[location-demo-analyze] free_report_persist_failed: ${msg}`);
    return payload;
  }
}

/** Fetch live data, run scoring, store in cache. Never throws — logs instead. */
async function fetchAndCache(lat: number, lon: number, locale: 'ru' | 'en'): Promise<void> {
  try {
    const { elements, usedFallbackQuery, hadProviderFailure } = await fetchOsmData(lat, lon, {
      fastDemo: true,
      requestTimeoutMs: 5_500,
    });
    const analysis = locale === 'ru'
      ? withPublicVziV2(buildAnalysis(elements, lat, lon, {
          spatialFoundation: false,
          vziV2: vziV2MapCompleteness({ elementsCount: elements.length, hadProviderFailure, usedFallbackQuery }),
        }))
      : buildAnalysis(elements, lat, lon, { spatialFoundation: false });
    applyLocationDataIntegrityGate(analysis, {
      lat,
      lon,
      rawObjectsCount: elements.length,
      hadProviderFailure,
      usedFallbackQuery,
      cacheServed: false,
    });
    if (analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData) return;
    await cacheSet(lat, lon, analysis, sourceLabel(usedFallbackQuery), elements.length);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[location-demo-analyze] background_refresh_failed lat=${lat} lon=${lon}: ${message}`);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      lat?: unknown;
      lon?: unknown;
      spatialFoundation?: unknown;
      locale?: unknown;
      inputAddress?: unknown;
      geocodeResult?: unknown;
    };
    const lat = typeof body.lat === 'number' ? body.lat : null;
    const lon = typeof body.lon === 'number' ? body.lon : null;
    const wantSpatial = body.spatialFoundation === true;
    const locale: 'en' | 'ru' = body.locale === 'en' ? 'en' : 'ru';
    const inputAddress = parseOptionalInputAddress(body.inputAddress);
    const geocodeResult = parseOptionalGeocodeResult(body.geocodeResult);

    if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return NextResponse.json({ error: 'lat/lon required' }, { status: 400 });
    }

    // ── Cache check (residential / default pipeline only) ─────────────────────
    // Commercial spatial variant mutates magnet scores — never read/write the shared coord cache row.
    let cached = wantSpatial ? null : await cacheGet(lat, lon);

    if (cached) {
      const probeLat = cached.entry.lat ?? lat;
      const probeLon = cached.entry.lon ?? lon;
      const patchedProbe = patchLegacyLocationAnalysis({
        ...cached.entry.analysis,
        accessibilityStops: cached.entry.analysis.accessibilityStops ?? [],
      });
      if (
        !cacheEntryPassesDataIntegrity({
          elementsCount: cached.entry.elementsCount,
          lat: probeLat,
          lon: probeLon,
          analysis: patchedProbe,
        })
      ) {
        await cacheEvictCoord(lat, lon);
        cached = null;
      }
    }

    if (cached) {
      const meta: AnalysisMeta = {
        freshness: cached.freshness,
        updatedAt: new Date(cached.entry.updatedAt).toISOString(),
        source: cached.entry.source,
        cached: true,
        ...(cached.freshness === 'stale' ? { refreshing: true } : {}),
      };
      meta.warnings = buildWarnings({
        elementsCount: cached.entry.elementsCount,
        usedFallbackQuery: meta.usedFallbackQuery,
        locale,
      });
      meta.confidence = confidenceFromSignals({
        elementsCount: cached.entry.elementsCount,
        usedFallbackQuery: meta.usedFallbackQuery,
      });

      // Return cached result immediately — no "Нет данных" when data exists.
      // If stale, kick off a background refresh (fire-and-forget).
      if (cached.freshness === 'stale') {
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        fetchAndCache(lat, lon, locale);
      }

      const ca = patchLegacyLocationAnalysis({
        ...cached.entry.analysis,
        accessibilityStops: cached.entry.analysis.accessibilityStops ?? [],
      });
      if (locale === 'ru' && !ca.vziV2Public) ca.vziV2Public = unavailableVziV2Public();
      if (locale !== 'ru') {
        delete ca.vziV2Public;
        delete ca.vziV2;
      }
      const usedFb = cached.entry.source.includes('fallback');
      applyLocationDataIntegrityGate(ca, {
        lat,
        lon,
        rawObjectsCount: cached.entry.elementsCount,
        hadProviderFailure: false,
        usedFallbackQuery: usedFb,
        cacheServed: true,
      });
      mergeAnalysisIntegrityWarnings(meta, ca, locale);
      attachIntegrityMeta(meta, ca);

      if (isKorzunDiagnosticCoords(lat, lon)) {
        logKorzunPipelineDiagnostics({
          lat,
          lon,
          elementsCount: cached.entry.elementsCount,
          analysis: ca,
          cached: true,
        });
      }
      console.info(
        `[location-demo-analyze] result ` +
        `lat=${lat} lon=${lon} ` +
        `elements=${cached.entry.elementsCount} ` +
        `magnets=${ca.magnets.length} ` +
        `competitors=${ca.competitors.length} ` +
        `evergreenIndex=${ca.evergreenIndex} ` +
        `scoreBand=${ca.scoreBand} ` +
        `locationScore=${ca.locationScore?.location_score ?? 'n/a'} ` +
        `recommendedStrategy=${ca.locationScore?.recommended_strategy ?? 'n/a'} ` +
        `demandType=${ca.demandType} ` +
        `audience=${ca.audienceAnalysis?.primaryAudience ?? 'n/a'} ` +
        `audienceFallback=${ca.audienceAnalysis?.fallbackMode ?? false} ` +
        `audienceFit=${ca.audienceAnalysis?.audienceFitScore ?? 'n/a'} ` +
        `clusterDetected=${ca.gravityExplanation.clusterDetected} ` +
        `competitorPressure=${ca.gravityExplanation.competitorPressureLevel} ` +
        `usedFallbackQuery=${!!meta.usedFallbackQuery} ` +
        `spatialFoundation=false ` +
        `cached=true freshness=${cached.freshness}`,
      );

      const payload = withDemoSanityPayload({
        analysis: ca,
        elementsCount: cached.entry.elementsCount,
        meta,
        locale,
        wantSpatial,
        lat,
        lon,
        inputAddress,
        geocodeResult,
      });
      return NextResponse.json(await withPersistedFreeReport({
        payload,
        locale,
        wantSpatial,
        inputAddress,
        address: geocodeResult?.displayName?.trim() || inputAddress || `${lat}, ${lon}`,
      }));
    }

    // ── Cache miss: live fetch ─────────────────────────────────────────────────
    const { elements, hadProviderFailure, usedFallbackQuery, overpassDiagnostics } = await fetchOsmData(lat, lon, {
      fastDemo: true,
      requestTimeoutMs: 5_500,
    });
    const analysis = locale === 'ru'
      ? withPublicVziV2(buildAnalysis(elements, lat, lon, {
          spatialFoundation: wantSpatial,
          vziV2: vziV2MapCompleteness({ elementsCount: elements.length, hadProviderFailure, usedFallbackQuery }),
        }))
      : buildAnalysis(elements, lat, lon, { spatialFoundation: wantSpatial });
    applyLocationDataIntegrityGate(analysis, {
      lat,
      lon,
      rawObjectsCount: elements.length,
      hadProviderFailure,
      usedFallbackQuery,
      cacheServed: false,
    });
    if (isKorzunDiagnosticCoords(lat, lon)) {
      logKorzunPipelineDiagnostics({
        lat,
        lon,
        elementsCount: elements.length,
        elements,
        analysis,
        cached: false,
      });
    }
    const src = sourceLabel(usedFallbackQuery);
    if (!wantSpatial && !analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData) {
      await cacheSet(lat, lon, analysis, src, elements.length);
    }

    if (usedFallbackQuery) {
      console.warn(`[location-demo-analyze] magnet_provider used_fallback_query count=${elements.length}`);
    }
    if (elements.length === 0) {
      console.warn(
        `[location-demo-analyze] magnet_provider status=${hadProviderFailure ? 'unavailable' : 'empty_area'} lat=${lat} lon=${lon}`,
      );
    }

    const meta: AnalysisMeta = {
      freshness: 'fresh',
      updatedAt: new Date().toISOString(),
      source: src,
      cached: false,
      ...(usedFallbackQuery ? { usedFallbackQuery: true } : {}),
    };
    attachOverpassDiagnosticsMeta(meta, overpassDiagnostics);
    meta.warnings = buildWarnings({
      elementsCount: elements.length,
      usedFallbackQuery,
      hadProviderFailure,
      locale,
    });
    meta.confidence = confidenceFromSignals({
      elementsCount: elements.length,
      usedFallbackQuery,
      hadProviderFailure,
    });
    mergeAnalysisIntegrityWarnings(meta, analysis, locale);
    attachIntegrityMeta(meta, analysis);

    // ── Structured diagnostics — always logged; helps detect silent regressions ──
    console.info(
      `[location-demo-analyze] result ` +
      `lat=${lat} lon=${lon} ` +
      `elements=${elements.length} ` +
      `magnets=${analysis.magnets.length} ` +
      `competitors=${analysis.competitors.length} ` +
      `evergreenIndex=${analysis.evergreenIndex} ` +
      `scoreBand=${analysis.scoreBand} ` +
      `locationScore=${analysis.locationScore?.location_score ?? 'n/a'} ` +
      `recommendedStrategy=${analysis.locationScore?.recommended_strategy ?? 'n/a'} ` +
      `demandType=${analysis.demandType} ` +
      `audience=${analysis.audienceAnalysis?.primaryAudience ?? 'n/a'} ` +
      `audienceFallback=${analysis.audienceAnalysis?.fallbackMode ?? false} ` +
      `audienceFit=${analysis.audienceAnalysis?.audienceFitScore ?? 'n/a'} ` +
      `clusterDetected=${analysis.gravityExplanation.clusterDetected} ` +
      `competitorPressure=${analysis.gravityExplanation.competitorPressureLevel} ` +
        `usedFallbackQuery=${!!usedFallbackQuery} ` +
        `spatialFoundation=${wantSpatial} ` +
        `cached=false ` +
        `overpassAttemptCount=${meta.overpassAttemptCount ?? 'n/a'} ` +
        `overpassEndpoint=${meta.overpassEndpoint ?? 'n/a'} ` +
        `overpassQueryMode=${meta.overpassQueryMode ?? 'n/a'} ` +
        `overpassDurationMs=${meta.overpassDurationMs ?? 'n/a'} ` +
        `overpassFailureReason=${meta.overpassFailureReason ?? 'n/a'}`,
    );

    const payload = withDemoSanityPayload({
      analysis,
      elementsCount: elements.length,
      meta,
      locale,
      wantSpatial,
      lat,
      lon,
      osmElements: elements,
      inputAddress,
      geocodeResult,
    });
    return NextResponse.json(await withPersistedFreeReport({
      payload,
      locale,
      wantSpatial,
      inputAddress,
      address: geocodeResult?.displayName?.trim() || inputAddress || `${lat}, ${lon}`,
      rawOsmElements: elements,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[location-demo-analyze] failed: ${message}`);
    return NextResponse.json({ error: 'analysis_failed' }, { status: 502 });
  }
}
