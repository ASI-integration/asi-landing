/**
 * Sutochno occupancy snapshot → existing Live Core circuit and lifecycle.
 * Does not create a second channel manager or a live send path.
 */
import type { SutochnoOfflineLiveCoreAdapter } from './channel-manager-sutochno-adapter';
import type { AsiChannelLifecycleIntegration } from './channel-manager-lifecycle-integration';
import {
  AsiLiveCoreOfflineCircuit,
  type ApplyResult,
  type CircuitBookingEvent,
  type OwnerAuthorityMode,
} from './channel-manager-offline-circuit';
import type { ChannelLiveExternalBooking } from './channel-manager-live-core';

export type SutochnoIngestResult = {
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
  channel = 'sutochno',
): CircuitBookingEvent {
  const op = booking.status === 'cancelled' || booking.changeKind === 'cancelled' ? 'cancelled'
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

export async function ingestSutochnoSnapshotIntoCircuit(input: {
  adapter: SutochnoOfflineLiveCoreAdapter;
  circuit: AsiLiveCoreOfflineCircuit;
  lifecycle?: AsiChannelLifecycleIntegration;
  ownerMode?: OwnerAuthorityMode;
}): Promise<SutochnoIngestResult> {
  void input.ownerMode;
  if (input.adapter.asiAccountId !== input.circuit.accountId ||
      (input.lifecycle && input.lifecycle.circuit !== input.circuit)) {
    throw Object.assign(
      new Error(
        `Несовпадение аккаунта адаптера (${input.adapter.asiAccountId}) и контура (${input.circuit.accountId}).`,
      ),
      { code: 'account_scope_mismatch', statusCode: 403 },
    );
  }
  const properties = await input.adapter.listExternalProperties();
  const unmatchedListings = input.adapter.unmatchedListings(properties).map((item) => item.externalObjectId);
  const bookings = await input.adapter.fetchInitialBookingSnapshot();
  const events: CircuitBookingEvent[] = [];

  for (const booking of bookings) {
    const propertyId = booking.externalObjectId
      ? input.adapter.matchedPropertyId(booking.externalObjectId)
      : undefined;
    if (!propertyId) {
      continue;
    }
    if(propertyId!==input.circuit.propertyId)throw Object.assign(Error('snapshot_property_scope_mismatch'),{code:'account_scope_mismatch'});
    events.push(toEvent(booking, propertyId));
  }
  const accepted = input.lifecycle ? input.lifecycle.applySnapshotAtomically(events) : input.circuit.applySnapshotAtomically(events);

  return {
    accepted,
    unmatchedListings,
    financeCommissionInvented: false,
    realSends: 0,
    realNetwork: 0,
    wroteOutbound: false,
  };
}
