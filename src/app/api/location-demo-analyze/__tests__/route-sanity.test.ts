import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LocationAnalysis, MagnetItem, NeighborhoodEnvironmentLayer, ScoreBand } from '@/lib/location/types';

const mockFetchOsmData = vi.fn();
const mockBuildAnalysis = vi.fn();
const mockCacheGet = vi.fn();
const mockCacheGetByAddress = vi.fn();
const mockCacheSet = vi.fn();
const mockCreateStandaloneReport = vi.fn();

const { cacheTable, geocode } = vi.hoisted(() => ({
  cacheTable: { from: vi.fn() },
  geocode: vi.fn(() => { throw new Error('Unexpected geocoding in the offline Location route fixture'); }),
}));
vi.mock('@/lib/location/address-providers/geocode-pipeline', () => ({
  geocodePlainAddressForMarket: geocode,
}));
vi.mock('@/lib/supabase', () => ({ supabase: { from: cacheTable.from } }));

vi.mock('@/lib/location', async () => {
  const actual = await vi.importActual<typeof import('@/lib/location')>('@/lib/location');
  return {
    ...actual,
    fetchOsmData: (...args: unknown[]) => mockFetchOsmData(...args),
    buildAnalysis: (...args: unknown[]) => mockBuildAnalysis(...args),
  };
});

vi.mock('@/lib/location/cache', () => ({
  cacheGet: (...args: unknown[]) => mockCacheGet(...args),
  cacheGetByAddress: (...args: unknown[]) => mockCacheGetByAddress(...args),
  normalizeAddress: (address: string) => address.toLowerCase(),
  cacheSet: (...args: unknown[]) => mockCacheSet(...args),
}));

vi.mock('@/lib/location/standalone-report-store', () => ({
  createStandaloneReport: (...args: unknown[]) => mockCreateStandaloneReport(...args),
}));

import { POST } from '../route';
import { POST as report } from '@/app/api/location-report/route';
const realCache = await vi.importActual<typeof import('@/lib/location/cache')>('@/lib/location/cache');
import { scoreVziV2 } from '@/lib/location/location-score';

function magnet(p: Partial<MagnetItem> & Pick<MagnetItem, 'categoryId' | 'name' | 'distance'>): MagnetItem {
  return {
    categoryLabel: p.categoryId,
    icon: '•',
    lat: 0,
    lon: 0,
    weight: p.weight ?? 4,
    permanenceType: p.permanenceType ?? 'permanent',
    scopeLevel: p.scopeLevel ?? 'local',
    strengthClass: p.strengthClass ?? 'medium',
    attractionScore: p.attractionScore ?? 3,
    ...p,
  };
}

const baseEnv: NeighborhoodEnvironmentLayer = {
  environmentalFrictionScore: 14,
  concernLevel: 'low',
  concernLabelEn: 'Low concern',
  concernLabelRu: 'Окружение: спокойное',
  reasonsEn: [],
  reasonsRu: [],
  environmentNarrativeEn: '',
  environmentNarrativeRu: '',
  confidence: 'medium',
  breakdown: {
    majorRoads01: 0.2,
    industrial01: 0.05,
    aviation01: 0.04,
    nightlife01: 0.05,
    transitCorridor01: 0.12,
    harshUrbanStack01: 0.18,
  },
};

function komendantskyFixture(): LocationAnalysis {
  const magnets: MagnetItem[] = [
    magnet({ categoryId: 'metro', name: 'Комендантский проспект', distance: 473, weight: 9, strengthClass: 'strong' }),
    magnet({ categoryId: 'metro', name: 'Вход 1', distance: 680, weight: 9, strengthClass: 'medium' }),
    magnet({ categoryId: 'metro', name: 'Вход 2', distance: 686, weight: 9, strengthClass: 'medium' }),
    magnet({ categoryId: 'attraction', name: 'Самолет - стрекоза', distance: 481, attractionScore: 2.1, strengthClass: 'weak' }),
    magnet({ categoryId: 'business', name: 'Ингосстрах', distance: 3, subType: 'office', weight: 4 }),
    magnet({ categoryId: 'business', name: 'Ренессанс страхование', distance: 236, subType: 'office', weight: 4 }),
    magnet({ categoryId: 'business', name: 'Марио', distance: 282, subType: 'office', weight: 4 }),
    magnet({ categoryId: 'business', name: 'Ренессанс Страхование', distance: 412, subType: 'office', weight: 4 }),
    magnet({ categoryId: 'business', name: 'Слетать.ру', distance: 445, subType: 'office', weight: 3 }),
    magnet({ categoryId: 'shopping_major', name: 'Крокус', distance: 794, weight: 4, strengthClass: 'medium' }),
    magnet({ categoryId: 'shopping_major', name: 'Сабина', distance: 854, weight: 4, strengthClass: 'medium' }),
    magnet({ categoryId: 'food', name: 'Локальное кафе', distance: 380 }),
    magnet({ categoryId: 'shopping_local', name: 'Локальный магазин', distance: 410 }),
  ];

  return {
    evergreenIndex: 93,
    scoreBand: 'strong' as ScoreBand,
    locationScore: {
      location_score: 99,
      rating: 'viable',
      breakdown: {
        demand_score: 99,
        supply_score: 60,
        magnet_score: 50,
        seasonality_score: 60,
        audience_fit_score: 62,
        accessibility_score: 50,
      },
      estimated_monthly_income: { short_term: 0, mid_term: 0, hybrid: 0 },
      income_model: { base_adr_rub: 0, base_occupancy_pct: 0 },
      top_positive_factors: [],
      top_negative_factors: [],
      recommended_strategy: 'hybrid',
    },
    magnets,
    magnetCountByCategory: {},
    accessibilityStops: [],
    competitors: [],
    gravityExplanation: {
      dominantMagnets: [],
      strongestZoneLabel: '',
      competitorPressureLevel: 'low',
      demandDistribution: 'split',
      demandType: 'mixed',
      clusterDetected: false,
      clusterSize: 0,
      scoreBreakdown: { attraction: 0, competitorPressure: 0, clusterBonus: 0, trafficBoost: 0 },
    },
    demandType: 'mixed',
    strongestMagnets: [],
    clusterZones: [],
    splitDemand: false,
    competitorPressure: 0,
    footTraffic: {
      modifierTier: 'moderate',
      boostPoints: 0,
      movementDensity: '',
      zoneActivity: '',
      flowStability: '',
      flowCharacter: '',
      transitVsTarget: { transitShare: 0.33, localActiveShare: 0.34, destinationShare: 0.33 },
      stability01: 0.5,
      concentration01: 0.5,
    },
    audienceAnalysis: {
      primaryAudience: 'BUSINESS',
      locationType: 'MIXED',
      audienceFitScore: 62,
      primaryMagnets: [],
      fallbackMode: false,
      audienceSharePct: 70,
      businessClusterDetected: true,
      primaryDriverLabel: '',
      lockedMode: false,
      demandFlowLabel: '',
    },
    neighborhoodEnvironment: baseEnv,
    heatmapPoints: [],
    scoringTrace: {
      coordinates: { lat: 60.014315, lon: 30.253552 },
      rawObjectsCount: 120,
      classifiedMagnets: magnets.map(m => ({
        categoryId: m.categoryId,
        name: m.name,
        distanceM: Math.round(m.distance),
        attractionScore: m.attractionScore,
        strengthClass: m.strengthClass,
      })),
      scoreFeatures: {
        evergreenIndex: 93,
        attractionScaled: 0,
        competitorPressure: 0,
        magnet_score: 50,
        demand_score: 99,
        supply_score: 60,
        accessibility_score: 50,
        audience_fit_score: 62,
        seasonality_score: 60,
      },
      baseScore: 99,
      capsApplied: [],
      finalScore: 99,
      evidence: [],
      publicBullets: [],
      removedPublicBullets: [],
      warnings: [],
    },
    conclusion: '',
  };
}

function fixtureWithMagnets(magnets: MagnetItem[], rawObjectsCount: number): LocationAnalysis {
  const base = komendantskyFixture();
  return {
    ...base,
    magnets,
    magnetCountByCategory: magnets.reduce<Record<string, number>>((acc, m) => {
      acc[m.categoryId] = (acc[m.categoryId] ?? 0) + 1;
      return acc;
    }, {}),
    strongestMagnets: magnets,
    scoringTrace: {
      ...base.scoringTrace!,
      rawObjectsCount,
      classifiedMagnets: magnets.map(m => ({
        categoryId: m.categoryId,
        name: m.name,
        distanceM: Math.round(m.distance),
        attractionScore: m.attractionScore,
        strengthClass: m.strengthClass,
      })),
      warnings: [],
    },
  };
}

describe('POST /api/location-demo-analyze sanity envelope', () => {
  beforeEach(() => {
    mockCacheGet.mockResolvedValue(null);
    mockCacheSet.mockResolvedValue(undefined);
    // Non-empty raw snapshot so integrity gate does not zero out the mocked analysis headliner.
    mockFetchOsmData.mockResolvedValue({
      elements: [{ type: 'node', id: 9_001_001, lat: 60.014315, lon: 30.253552, tags: { amenity: 'cafe', name: 'Fixture café' } }],
      hadProviderFailure: false,
      usedFallbackQuery: false,
    });
    mockBuildAnalysis.mockReturnValue(komendantskyFixture());
    mockCreateStandaloneReport.mockResolvedValue({ reportId: '22222222-2222-4222-8222-222222222222' });
  });

  it('computes and persists the same VZI for EN-first and RU-first requests', async () => {
    const call = (locale: 'ru'|'en') => POST(new Request('http://localhost/api/location-demo-analyze', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({lat:60.014315,lon:30.253552,locale}),
    }) as any);
    mockBuildAnalysis.mockClear();
    mockCacheSet.mockClear();
    mockBuildAnalysis.mockImplementation((_elements, _lat, _lon, options) => ({
      ...komendantskyFixture(),
      vziV2:scoreVziV2([], options.vziV2),
    }));
    try {
      const en=await call('en');
      const ru=await call('ru');
      expect(en.status).toBe(200);
      expect(ru.status).toBe(200);
      expect(mockBuildAnalysis.mock.calls[0][3]).toEqual(mockBuildAnalysis.mock.calls[1][3]);
      expect(mockBuildAnalysis.mock.calls[0][3]).toHaveProperty('vziV2');
      const enBody=await en.json(), ruBody=await ru.json();
      expect(enBody.analysis.vziV2Public).toBeDefined();
      expect(enBody.analysis.vziV2Public).toEqual(ruBody.analysis.vziV2Public);
      expect(mockCacheSet).toHaveBeenCalledTimes(2);
      expect(mockCacheSet.mock.calls[0][2].vziV2Public).toEqual(mockCacheSet.mock.calls[1][2].vziV2Public);
    } finally {mockBuildAnalysis.mockReset();mockBuildAnalysis.mockReturnValue(komendantskyFixture());}
  });

  it('uses the main report writer on a RU demo hit and refreshes the observed stale version', async () => {
    const lat = 60.014315;
    const lon = 30.253552;
    const version = '2026-07-12T10:00:00.123456+00:00';
    const entry = { analysis: komendantskyFixture(), lat, lon, updatedAt: Date.parse(version), version,
      source: 'osm-overpass', elementsCount: 1 };
    mockCacheGetByAddress.mockResolvedValueOnce({ entry, freshness: 'stale' });
    mockCacheSet.mockClear();
    mockFetchOsmData.mockClear();
    mockBuildAnalysis.mockImplementation((_elements, _lat, _lon, options) => ({
      ...komendantskyFixture(), vziV2: scoreVziV2([], options.vziV2),
    }));
    try {
      const response = await report(new Request('http://localhost/api/location-report', {
        method: 'POST', body: JSON.stringify({ address: 'Offline address', locale: 'en', is_paid: true }),
      }) as any);
      expect(response.status).toBe(200);
      expect(geocode).not.toHaveBeenCalled();
      const written = mockCacheSet.mock.calls[0][2];
      expect(written.vziV2Public).toBeDefined();
      const request = () => POST(new Request('http://localhost/api/location-demo-analyze', {
        method: 'POST', body: JSON.stringify({ lat, lon, locale: 'ru' }),
      }) as any);

      mockCacheGet.mockResolvedValueOnce({ entry: { ...entry, analysis: written }, freshness: 'fresh' });
      expect((await (await request()).json()).analysis.vziV2Public).toEqual(written.vziV2Public);
      expect(mockFetchOsmData).toHaveBeenCalledOnce();

      mockCacheGet.mockResolvedValueOnce({ entry: { ...entry, analysis: written }, freshness: 'stale' });
      expect((await (await request()).json()).meta.freshness).toBe('stale');
      expect(mockCacheSet).toHaveBeenLastCalledWith(lat, lon, expect.anything(), 'osm-overpass', 1, undefined, version);
    } finally { mockBuildAnalysis.mockReset(); mockBuildAnalysis.mockReturnValue(komendantskyFixture()); }
  });

  it('leaves a concurrent fresh cache replacement intact during a stale refresh', async () => {
    const { cacheGet, cacheSet } = realCache;
    const oldVersion = new Date(Date.now() - 11 * 60_000).toISOString();
    const newVersion = new Date().toISOString();
    const analysis = { ...komendantskyFixture(), vziV2Public: { status: 'insufficient_data' } } as LocationAnalysis;
    let row = { coord_key: '60.0143,30.2536', lat: 60.014315, lon: 30.253552, address_key: null,
      analysis, elements_count: 1, source: 'old', updated_at: oldVersion };
    const deleteRow = vi.fn();
    cacheTable.from.mockImplementation(() => ({
      delete: deleteRow,
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...row }, error: null }) }) }),
      update: (patch: Partial<typeof row>) => {
        let matches = true;
        const query = { eq(field: keyof typeof row, value: unknown) {
          matches &&= row[field] === value;
          return query;
        }, then(resolve: (result: { error: null }) => void) {
          if (matches) row = { ...row, ...patch };
          resolve({ error: null });
        } };
        return query;
      },
    }));
    try {
      const observed = await cacheGet(row.lat, row.lon);
      expect(observed?.freshness).toBe('stale');
      row = { ...row, source: 'concurrent', updated_at: newVersion };
      await cacheSet(row.lat, row.lon, analysis, 'stale-worker', 1, undefined, observed?.entry.version);
      expect(row.source).toBe('concurrent');
      expect(row.updated_at).toBe(newVersion);
      expect(deleteRow).not.toHaveBeenCalled();
    } finally { cacheTable.from.mockReset(); }
  });

  it('creates a saved free reportId for RU residential results', async () => {
    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lat: 60.014315,
        lon: 30.253552,
        locale: 'ru',
        inputAddress: 'Санкт-Петербург, Невский проспект, 88',
        geocodeResult: {
          lat: 60.014315,
          lon: 30.253552,
          displayName: 'Санкт-Петербург, Невский проспект, 88',
        },
      }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.meta.reportId).toBe('22222222-2222-4222-8222-222222222222');
    expect(body.meta.permalink).toBe('/ru/location-report/22222222-2222-4222-8222-222222222222');
    expect(mockCreateStandaloneReport).toHaveBeenCalledWith(expect.objectContaining({
      locale: 'ru',
      report: expect.objectContaining({
        reportMode: 'free',
        freeSummary: expect.any(Object),
      }),
    }));
  });

  it('returns capped RU demo display fields for weak-office cluster', async () => {
    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 60.014315, lon: 30.253552, locale: 'ru' }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.analysis.scoringTrace.finalScore).toBeLessThanOrEqual(70);
    expect(body.displayAudience).not.toBe('BUSINESS');
    expect(body.meta.demoSanity.verdictLabelRu).not.toBe('Сильная локация для командированных');
    expect(body.meta.demoSanity.capReasonsRu).toContain(
      'Рядом есть локальные офисные точки, но сильный деловой магнит не подтверждён.',
    );
  });

  it('passes geocodeResult into locationDecision for RU city mismatch (geocode_city_mismatch)', async () => {
    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lat: 60.014315,
        lon: 30.253552,
        locale: 'ru',
        inputAddress: 'Кемерово, 2-я Луговая ул., 27',
        geocodeResult: {
          lat: 60.014315,
          lon: 30.253552,
          locality: 'Сосновка',
          municipality: 'Сосновка',
          adminArea2: 'Новокузнецкий округ',
          adminArea1: 'Кемеровская область',
          displayName: '2-я Луговая ул., 27, Сосновка',
        },
      }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    const ld = body.analysis.locationDecision;
    expect(ld).toBeTruthy();
    expect(ld.publicSummary?.cityScale).toBe('unknown');
    expect(ld.warnings.some((w: string) => w.includes('warning: geocode_city_mismatch'))).toBe(true);
    expect(ld.demandKernelV1?.cityScaleInferenceProvenance).toMatch(/geocode_city_mismatch/);
  });

  it('uses fast-demo Overpass options for live map collection', async () => {
    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 56.3004529, lon: 44.077986, locale: 'ru' }),
    });

    const res = await POST(req as any);

    expect(res.status).toBe(200);
    expect(mockFetchOsmData).toHaveBeenCalledWith(
      56.3004529,
      44.077986,
      expect.objectContaining({ fastDemo: true, requestTimeoutMs: 5500 }),
    );
  });

  it('can include H3 diagnostics without changing the public score', async () => {
    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 60.014315, lon: 30.253552, locale: 'en' }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.meta.h3Diagnostics).toBeTruthy();
    expect(body.meta.h3Diagnostics.resolution).toBe(9);
    expect(body.meta.h3Diagnostics.centerCell).toEqual(expect.any(String));
    expect(body.analysis.locationDecision.finalScore).toBe(body.analysis.scoringTrace.finalScore);
    expect(body.analysis.locationDecision.publicSummary.finalScore).toBe(body.analysis.locationDecision.finalScore);
    expect(body.analysis.locationDecision.publicSummary.presentationDiagnostics).not.toHaveProperty('h3Diagnostics');
  });

  it('fallback success returns a partial usable result, not no-data', async () => {
    const hospital = magnet({
      categoryId: 'hospital',
      name: 'Городская больница',
      distance: 420,
      weight: 7,
      strengthClass: 'strong',
      attractionScore: 8,
    });
    mockFetchOsmData.mockResolvedValueOnce({
      elements: [{ type: 'node', id: 901, lat: 56.3, lon: 44.07, tags: { amenity: 'hospital', name: 'Городская больница' } }],
      hadProviderFailure: true,
      usedFallbackQuery: true,
      overpassDiagnostics: {
        overpassAttemptCount: 2,
        overpassEndpoint: 'https://overpass-api.de/api/interpreter',
        overpassQueryMode: 'light_fallback',
        overpassDurationMs: 812,
        overpassQuerySize: 1200,
        overpassQueryRadiusM: 1000,
        overpassFallbackAttempted: true,
        overpassFallbackSucceeded: true,
        overpassAttempts: [],
      },
    });
    mockBuildAnalysis.mockReturnValueOnce(fixtureWithMagnets([hospital], 1));

    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 56.3004529, lon: 44.077986, locale: 'ru' }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.meta.analysisUsableForPublicScore).toBe(true);
    expect(body.meta.retryRecommended).toBe(false);
    expect(body.meta.noDataReason).toBeNull();
    expect(body.meta.usedFallbackQuery).toBe(true);
    expect(body.meta.overpassQueryMode).toBe('light_fallback');
    expect(body.analysis.locationDecision.publicSummary.presentationDiagnostics.partialCartographicPreview).toBe(true);
  });

  it('total Overpass failure returns no-data with retryRecommended and no fake score', async () => {
    mockFetchOsmData.mockResolvedValueOnce({
      elements: [],
      hadProviderFailure: true,
      usedFallbackQuery: true,
      overpassDiagnostics: {
        overpassAttemptCount: 4,
        overpassQueryMode: 'light_fallback',
        overpassDurationMs: 1200,
        overpassFailureReason: 'http_504',
        overpassQuerySize: 1000,
        overpassQueryRadiusM: 1000,
        overpassFallbackAttempted: true,
        overpassFallbackSucceeded: false,
        overpassAttempts: [],
      },
    });
    mockBuildAnalysis.mockReturnValueOnce(fixtureWithMagnets([], 0));

    const req = new Request('http://localhost/api/location-demo-analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 56.3004529, lon: 44.077986, locale: 'ru' }),
    });

    const res = await POST(req as any);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.meta.analysisUsableForPublicScore).toBe(false);
    expect(body.meta.retryRecommended).toBe(true);
    expect(body.meta.noDataReason).toBe('osm_empty_result');
    expect(body.analysis.locationScore.location_score).toBe(0);
    expect(body.analysis.scoringTrace.finalScore).toBe(0);
    expect(body.meta.overpassFailureReason).toBe('http_504');
  });
});
