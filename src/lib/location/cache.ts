// ── Location analysis persistent cache ────────────────────────────────────────
// Backed by Supabase table `location_analysis_cache`.
// Schema: scripts/migrations/001_location_analysis_cache.sql
//
// Keys:
//   coord_key   — rounded coordinates "lat4,lon4" (≈11 m precision, PRIMARY KEY)
//   address_key — normalised address string (optional secondary lookup)
//
// Freshness windows:
//   FRESH_TTL_MS  — results within this window are served as-is (fresh)
//   MAX_STALE_MS  — rows older than this are ignored on read

import { normalizeRuAddressQuery } from './address-providers/ru-normalize';
import type { AddressMarket } from './address-providers/types';
import type { LocationAnalysis, AnalysisFreshness } from './types';
import { supabase } from '@/lib/supabase';
import { patchLegacyLocationAnalysis } from './foot-traffic';
import { validCoordinates } from './spatial-validation';

/** 10 minutes: results within this window are considered fresh */
const FRESH_TTL_MS = 10 * 60 * 1000;
/** 24 hours: entries older than this are ignored on read */
const MAX_STALE_MS = 24 * 60 * 60 * 1000;

interface CacheEntry {
  analysis: LocationAnalysis;
  /** Unix ms timestamp of the last successful live fetch */
  updatedAt: number;
  version?: string;
  source: string;
  elementsCount: number;
  /** Resolved coordinates — available when the entry was found by address lookup */
  lat?: number;
  lon?: number;
}

export interface CacheResult {
  entry: CacheEntry;
  freshness: AnalysisFreshness;
}

// ── Row shape as returned by Supabase ────────────────────────────────────────

interface CacheRow {
  coord_key: string;
  lat: number;
  lon: number;
  address_key: string | null;
  analysis: LocationAnalysis;
  elements_count: number;
  source: string;
  updated_at: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function makeCoordKey(lat: number, lon: number): string {
  return `${lat.toFixed(4)},${lon.toFixed(4)}`;
}

export function normalizeAddress(address: string): string {
  return address.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ').replace(/\s*,\s*/gu, ', ');
}

function addressKey(address: string, market: AddressMarket): string {
  const scopedAddress = market === 'ru' ? normalizeRuAddressQuery(address).normalized : address;
  return JSON.stringify([market, normalizeAddress(scopedAddress)]);
}

function rowToResult(row: CacheRow): CacheResult | null {
  const updatedAt = new Date(row.updated_at).getTime();
  const age = Date.now() - updatedAt;
  // Corrupt/future provenance must not become indefinitely fresh evidence.
  if (!Number.isFinite(updatedAt) || age < 0 || age > MAX_STALE_MS || !validCoordinates(row)) return null;
  const freshness: AnalysisFreshness = age < FRESH_TTL_MS ? 'fresh' : 'stale';
  const analysis = patchLegacyLocationAnalysis({
    ...row.analysis,
    accessibilityStops: row.analysis.accessibilityStops ?? [],
  });
  return {
    entry: {
      analysis,
      updatedAt,
      version: row.updated_at,
      source: row.source,
      elementsCount: row.elements_count,
      lat: row.lat,
      lon: row.lon,
    },
    freshness,
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

/** Look up by coordinates. Returns null on miss or expired entry. */
export async function cacheGet(lat: number, lon: number): Promise<CacheResult | null> {
  try {
    const { data, error } = await supabase
      .from('location_analysis_cache')
      .select('coord_key, lat, lon, address_key, analysis, elements_count, source, updated_at')
      .eq('coord_key', makeCoordKey(lat, lon))
      .maybeSingle<CacheRow>();

    if (error || !data || data.lat !== lat || data.lon !== lon) return null;

    return rowToResult(data);
  } catch {
    return null;
  }
}

/** Look up by normalized address string. Returns null on miss. */
export async function cacheGetByAddress(address: string, market: AddressMarket): Promise<CacheResult | null> {
  try {
    const { data, error } = await supabase
      .from('location_analysis_cache')
      .select('coord_key, lat, lon, address_key, analysis, elements_count, source, updated_at')
      .eq('address_key', addressKey(address, market))
      .maybeSingle<CacheRow>();

    if (error || !data) return null;

    return rowToResult(data);
  } catch {
    return null;
  }
}

/** Store a live-fetched result. Pass address to also index by address. */
export async function cacheSet(
  lat: number,
  lon: number,
  analysis: LocationAnalysis,
  source: string,
  elementsCount: number,
  address?: string,
  observedVersion?: string,
  market?: AddressMarket,
): Promise<void> {
  try {
    if (!analysis.vziV2Public) return;
    const row = {
      coord_key: makeCoordKey(lat, lon),
      lat,
      lon,
      analysis,
      elements_count: elementsCount,
      source,
      updated_at: new Date().toISOString(),
      ...(address != null && market ? { address_key: addressKey(address, market) } : {}),
    };
    const table = supabase.from('location_analysis_cache');
    if (observedVersion !== undefined) {
      // Ignore a refresh if another writer already published a newer version.
      await table.update(row).eq('coord_key', row.coord_key)
        .eq('updated_at', observedVersion);
    } else {
      await table.upsert(row, { onConflict: 'coord_key', ignoreDuplicates: true });
      // An expired row is invisible to readers but still occupies the key.
      await table.update(row).eq('coord_key', row.coord_key).eq('lat', lat).eq('lon', lon)
        .lt('updated_at', new Date(Date.now() - MAX_STALE_MS).toISOString());
    }
  } catch {
    // Non-fatal: cache miss is acceptable, scoring still works
  }
}

/** Evict all entries older than MAX_STALE_MS. Safe to call periodically. */
export async function cachePurgeExpired(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - MAX_STALE_MS).toISOString();
    await supabase
      .from('location_analysis_cache')
      .delete()
      .lt('updated_at', cutoff);
  } catch {
    // Best-effort purge — ignore failures
  }
}
