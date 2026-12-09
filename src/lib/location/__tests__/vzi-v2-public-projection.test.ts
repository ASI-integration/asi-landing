import { describe, expect, it } from 'vitest';
import { buildAnalysis, buildRuVziV2Analysis } from '../gravity-scoring';
import { buildLocationDecision } from '../location-decision-kernel';
import { projectVziV2Public, publicScorePresentationFromDecision, resolveVziV2Public, withPublicVziV2 } from '../location-score-public';
import { resolveRuResidentialVziProjection } from '../ru-residential-ui-projection';
import { buildFreeLocationReportViewModel } from '../free-report-renderer';
import { buildLocationStandaloneReport } from '../standalone-report';
import { buildGeneratedLocationReportDocument, buildLocationReportPrintHtml } from '../location-report-engine';
import { buildPremiumPdfViewModel } from '../premium-pdf-view-model';
import { scoreVziV2 } from '../location-score';
import type { OSMElement } from '../types';

const lat = 55.75, lon = 37.62;
const address = 'Test address';
const elements: OSMElement[] = [
  { type: 'node', id: 1, lat: lat + 0.003, lon, tags: { office: 'company', name: 'Business center' } },
  { type: 'node', id: 2, lat: lat + 0.006, lon, tags: { railway: 'subway_entrance', name: 'Metro' } },
  { type: 'node', id: 3, lat: lat + 0.005, lon, tags: { natural: 'beach', name: 'Beach' } },
];

describe('LOC-03 VZI presentation custody', () => {
  for (const [label, completeness, expected] of [
    ['complete', { sources: 1, allowlist: 1, geocode: 1 }, 'published'],
    ['partial', { sources: 0.5, allowlist: 0, geocode: 1 }, 'interval'],
    ['incomplete', { sources: 0, allowlist: 0, geocode: 1 }, 'insufficient_data'],
  ] as const) {
    it('uses the same ' + label + ' projection in UI, saved report, print and premium PDF model', () => {
      const analysis = buildAnalysis(elements, lat, lon, { vziV2: completeness });
      const decision = buildLocationDecision({ analysis, inputAddress: address, coordinates: { lat, lon }, rawElements: elements, locale: 'ru' });
      analysis.locationDecision = decision;
      const canonical = projectVziV2Public(analysis.vziV2!);
      expect(canonical.status).toBe(expected);
      expect(resolveRuResidentialVziProjection(analysis, decision)).toEqual(canonical);
      expect(publicScorePresentationFromDecision(decision)?.labelRu).toBe(canonical.labelRu);
      const ui = buildFreeLocationReportViewModel({ analysis, decision, address });
      expect(ui.vziV2Public).toEqual(canonical);
      expect(ui.publicScore).toBe(canonical.score);
      expect(ui.publicScoreLabelRu).toBe(canonical.labelRu);
      expect(ui.heroContractRu?.card1.title).toBe(canonical.labelRu);
      expect(ui.shortVerdict).toBe(canonical.explanationRu);
      for (const reportMode of ['free', 'paid'] as const) {
        const report = buildLocationStandaloneReport({ address, analysis, verdict: 'Test', reportMode, market: 'RU', coordinates: { lat, lon }, rawOsmElements: elements });
        const doc = buildGeneratedLocationReportDocument({
          id: 'loc03-' + label + '-' + reportMode, locale: 'ru', address, report_version: 'v1', report,
          created_at: report.generated_at_iso,
        });
        expect(report.vziV2Public).toEqual(canonical);
        expect(doc.freeSummary.vziV2Public).toEqual(canonical);
        expect(doc.freeSummary.publicScore).toBe(canonical.score);
        expect(doc.freeSummary.conclusionRu).toContain(canonical.labelRu);
        expect(doc.freeSummary.conclusionRu).toContain(canonical.explanationRu);
        expect(buildLocationReportPrintHtml(doc)).toContain(canonical.labelRu);
        const pdf = buildPremiumPdfViewModel(doc);
        expect(pdf.summary.conclusion.value).toContain(canonical.labelRu);
        expect(pdf.summary.conclusion.value).toContain(canonical.explanationRu);
        expect(pdf.cover.disclaimerRu).toContain(canonical.labelRu);
      }
    });
  }
  it('does not expose raw research objects on RU report input and never turns failed map data into zero', () => {
    const analysis = buildRuVziV2Analysis(elements, lat, lon, { hadProviderFailure: true });
    expect(analysis.vziV2).toBeUndefined();
    expect(analysis.vziV2Public?.status).toBe('insufficient_data');
    expect(analysis.vziV2Public?.score).toBeNull();
    const complete = buildRuVziV2Analysis(elements, lat, lon, { hadProviderFailure: false, verifiedAddress: true });
    expect(complete.vziV2Public?.status).toBe('interval');
    expect(complete.vziV2Public?.score).toBeNull();
    complete.analysisIntegrity = { analysisIncomplete: true, scoreBlockedDueToIncompleteData: true, reasons: ['failed'] };
    expect(resolveVziV2Public(complete)?.status).toBe('insufficient_data');
  });
  it('keeps zero from complete evidence distinct from unavailable evidence', () => {
    const r = scoreVziV2([], { sources: 1, allowlist: 1, geocode: 1 });
    expect(projectVziV2Public(r).score).toBe(0);
    expect(projectVziV2Public(r, true).score).toBeNull();
  });
});

it.each(['analysisIncomplete','scoreBlockedDueToIncompleteData'] as const)('blocks serialization of an otherwise complete VZI result when %s is set',flag=>{
 const analysis=buildAnalysis(elements,lat,lon,{vziV2:{sources:1,allowlist:1,geocode:1}});
 expect(withPublicVziV2(analysis).vziV2Public?.status).toBe('published');
 analysis.analysisIntegrity={analysisIncomplete:false,scoreBlockedDueToIncompleteData:false,reasons:[],[flag]:true};
 const result=withPublicVziV2(analysis);expect(result.vziV2).toBeUndefined();expect(result.vziV2Public).toMatchObject({status:'insufficient_data',score:null,interval:null});expect(result.seasonalBeachCandidate).toBeUndefined();
});
