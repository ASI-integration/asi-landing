import { describe, expect, it } from 'vitest';
import { buildAnalysis, vziV2ObjectFromMagnet } from '../gravity-scoring';
import { scoreVziV2 } from '../location-score';
import type { OSMElement } from '../types';

const completeness = { sources: 1, allowlist: 1, geocode: 1 };
const lat = 55.75, lon = 37.62;
const node = (id: number, km: number, tags: Record<string, string>): OSMElement => ({
  type: 'node', id, lat: lat + km / 111.2, lon, tags,
});

describe('LOC-01 VZI V2 opt-in integration', () => {
  it('keeps V1 output unchanged while returning independent V2 and rings', () => {
    const data = [
      node(1, 0.3, { railway: 'subway_entrance', name: 'Metro' }),
      node(2, 0.4, { amenity: 'cafe', name: 'Cafe' }),
      node(3, 0.6, { office: 'company', name: 'Business center' }),
      node(4, 2, { amenity: 'conference_centre', name: 'Expo' }),
      node(5, 4, { railway: 'station', name: 'Rail station' }),
      node(6, 8, { aeroway: 'aerodrome', name: 'Airport', iata: 'ABC' }),
      node(7, 0.2, { natural: 'beach', name: 'Beach' }),
    ];
    const legacy = buildAnalysis(data, lat, lon);
    const experimental = buildAnalysis(data, lat, lon, { vziV2: completeness });
    const { vziV2, ...rest } = experimental;
    expect(rest).toEqual(legacy);
    expect(legacy.vziV2).toBeUndefined();
    expect(vziV2?.objects.map(o => o.category)).not.toContain('metro');
    expect(vziV2?.objects.map(o => o.name)).not.toContain('Cafe');
    expect(vziV2?.rings[1]).toContain('Business center');
    expect(vziV2?.rings[3]).toContain('Expo');
    expect(vziV2?.rings[5]).toContain('Rail station');
    expect(vziV2?.rings[10]).toContain('Airport');
    expect(vziV2?.seasonal.raw).toBeGreaterThan(0);
  });
  it('does not score an airport twice when duplicate OSM representations exist', () => {
    const airport = node(1, 8, { aeroway: 'aerodrome', name: 'Airport', iata: 'ABC' });
    const duplicate = node(2, 8.1, { aeroway: 'aerodrome', name: 'Airport', iata: 'ABC' });
    const terminal = node(3, 7.9, { aeroway: 'terminal', name: 'Terminal' });
    const result = buildAnalysis([airport, duplicate, terminal, airport], lat, lon, { vziV2: completeness });
    expect(result.vziV2?.objects).toHaveLength(1);
  });
  it('uses the original coefficient for repeat and size/significance', () => {
    const base = { name: 'CBD', category: 'business_cbd', d_geo: 300 };
    const a = scoreVziV2([base], completeness);
    const b = scoreVziV2([{ ...base, S: 2, Sig: 1.5 }], completeness);
    expect(b.objects[0].trace.S).toBe(2);
    expect(b.objects[0].trace.Sig).toBe(1.5);
    expect(b.objects[0].contribution).toBeCloseTo(a.objects[0].contribution * 3, 3);
    expect(a.objects[0].trace.R).toBe(0.94);
  });
  it('does not infer major anchors from generic office, hotel or local retail', () => {
    for (const categoryId of ['metro', 'major_hotel', 'shopping_local', 'education_local', 'food']) {
      expect(vziV2ObjectFromMagnet({ categoryId, name: 'Local', distance: 300 })).toBeNull();
    }
    expect(vziV2ObjectFromMagnet({ categoryId: 'business', subType: 'office', name: 'Bank office', distance: 300 })).toBeNull();
  });
  it('keeps incomplete evidence unpublished and rejects invalid confidence', () => {
    expect(buildAnalysis([], lat, lon, { vziV2: { sources: 0, allowlist: 0, geocode: 1 } }).vziV2?.vzi).toBeNull();
    expect(() => scoreVziV2([], { sources: NaN, allowlist: 1, geocode: 1 })).toThrow();
  });
});
