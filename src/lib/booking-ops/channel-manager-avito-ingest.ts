/**
 * Avito snapshot → existing Live Core circuit and lifecycle coordinator.
 * Does not create a second channel manager or a live send path.
 */
import type { AvitoOfflineLiveCoreAdapter } from './channel-manager-avito-adapter';
import type { AsiChannelLifecycleIntegration } from './channel-manager-lifecycle-integration';
import {
  AsiLiveCoreOfflineCircuit,
  type ApplyResult,
  type CircuitBookingEvent,
  type OwnerAuthorityMode,
} from './channel-manager-offline-circuit';
import type { ChannelLiveExternalBooking } from './channel-manager-live-core';

export type AvitoIngestResult = {
  accepted: ApplyResult[];
  unmatchedListings: string[];
  financeCommissionInvented: false;
  realSends: 0;
  realNetwork: 0;
  wroteOutbound: false;
};

function toEvent(
  booking: ChannelLiveExternalBooking,
  propertyId: string,
  channel = 'avito',
): CircuitBookingEvent {
  const op = booking.changeKind === 'cancelled' ? 'cancelled'
    : booking.changeKind === 'restored' ? 'restored'
      : booking.changeKind === 'created' ? 'created'
        : 'updated';
  return {
    op,
    externalBookingId: booking.externalBookingId,
    propertyId,
    checkInDate: booking.checkInDate ?? '',
    checkOutDate: booking.checkOutDate ?? '',
    status: booking.status,
    changeKind: booking.changeKind,
    guestSafeName: booking.guestSafeName,
    guestContactRef: booking.guestContactRef,
    externalRevision: booking.externalRevision,
    contactRevision: booking.contactRevision,
    channel,
  };
}

export async function ingestAvitoSnapshotIntoCircuit(input: {
  adapter: AvitoOfflineLiveCoreAdapter;
  circuit: AsiLiveCoreOfflineCircuit;
  lifecycle?: AsiChannelLifecycleIntegration;
  ownerMode?: OwnerAuthorityMode;
}): Promise<AvitoIngestResult> {
  void input.ownerMode;
  if (input.adapter.asiAccountId !== input.circuit.accountId ||
      (input.lifecycle && input.lifecycle.circuit !== input.circuit)) {
    throw Object.assign(new Error('Avito adapter/circuit account mismatch'), {
      code: 'account_scope_mismatch', statusCode: 403,
    });
  }
  const {properties,bookings}=await input.adapter.readSnapshot();
  const unmatchedListings = input.adapter.unmatchedListings(properties).map((item) => item.externalObjectId);
  const accepted: ApplyResult[] = [];

  for (const booking of bookings) {
    const propertyId = booking.externalObjectId
      ? input.adapter.matchedPropertyId(booking.externalObjectId)
      : undefined;
    if (!propertyId) continue;
    const event = toEvent(booking, propertyId);
    const result = input.lifecycle
      ? input.lifecycle.applyChannelEvent(event)
      : input.circuit.applyEvent(event);
    accepted.push(result);
  }

  return {
    accepted,
    unmatchedListings,
    financeCommissionInvented: false,
    realSends: 0,
    realNetwork: 0,
    wroteOutbound: false,
  };
}
