/**
 * Separate Russian registration / migration-accounting adapter.
 *
 * Uses existing MVD statuses and legal-readiness computation. Does not store
 * passport data in guest memory, does not file with MVD, and does not claim
 * that current legal requirements are independently verified.
 */
import {
  computeGuestLegalReadiness,
  type GuestLegalReadiness,
  type MvdStatus,
} from './guest-legal-deposit-mvd-execution';

export const RU_MVD_EXTERNAL_SEND_DISABLED = 'mvd_external_send_disabled';
export const RU_MVD_LEGAL_BASIS_UNVERIFIED = 'mvd_legal_basis_unverified';

export type RuLodgingKind = 'short_term_dwelling' | 'hotel' | 'hostel' | 'not_accommodation';
export type RuReceivingPartyStatus =
  | 'individual_host'
  | 'legal_entity'
  | 'hotel_operator'
  | 'not_receiving_party';
export type RuGuestLegalStatus = 'ru_citizen' | 'foreign_citizen' | 'stateless' | 'unknown';
export type RuOfficialMvdChannel =
  | 'gosuslugi'
  | 'mvd_territorial'
  | 'hotel_accounting'
  | 'not_applicable';

export type RuMvdApplicabilityInput = {
  jurisdiction: 'RU' | 'other';
  lodgingKind: RuLodgingKind;
  receivingParty: RuReceivingPartyStatus;
  guestStatus: RuGuestLegalStatus;
  stayNights: number;
};

export type RuMvdApplicability = {
  applicable: boolean;
  mvdStatus: MvdStatus;
  officialChannel: RuOfficialMvdChannel;
  reason: string;
  legalBasisVerified: false;
  requirementsReviewRequired: true;
};

export type RuMvdSealedPayload = {
  bookingId: string;
  containsPassport: true;
  storedInGuestMemory: false;
  fields: ReadonlyArray<'guest_status' | 'stay_dates' | 'receiving_party' | 'document_ref_token'>;
  documentRefToken: string;
};

export type RuMvdPacket = {
  bookingId: string;
  applicable: boolean;
  status: MvdStatus;
  officialChannel: RuOfficialMvdChannel;
  prepared: boolean;
  validated: boolean;
  submitted: false;
  accepted: false;
  dueAt: string | null;
  sealed: RuMvdSealedPayload | null;
  journal: Array<{ at: string; kind: string; message: string }>;
};

const FOREIGN_STATUSES = new Set<RuGuestLegalStatus>(['foreign_citizen', 'stateless']);

export function evaluateRuMvdApplicability(input: RuMvdApplicabilityInput): RuMvdApplicability {
  const base = {
    legalBasisVerified: false as const,
    requirementsReviewRequired: true as const,
  };
  if (input.jurisdiction !== 'RU') {
    return {
      ...base,
      applicable: false,
      mvdStatus: 'not_required',
      officialChannel: 'not_applicable',
      reason: 'Требования МВД РФ не применяются вне российской юрисдикции.',
    };
  }
  if (input.lodgingKind === 'not_accommodation' || input.stayNights <= 0) {
    return {
      ...base,
      applicable: false,
      mvdStatus: 'not_required',
      officialChannel: 'not_applicable',
      reason: 'Объект не является размещением с проживанием.',
    };
  }
  if (input.receivingParty === 'not_receiving_party') {
    return {
      ...base,
      applicable: false,
      mvdStatus: 'not_required',
      officialChannel: 'not_applicable',
      reason: 'Принимающая сторона не обязана вести миграционный учёт по этому объекту.',
    };
  }
  if (input.guestStatus === 'ru_citizen') {
    return {
      ...base,
      applicable: false,
      mvdStatus: 'not_required',
      officialChannel: 'not_applicable',
      reason: 'Миграционный учёт иностранного гражданина не применим к гражданину РФ. Рабочее правило, не юридическая приёмка.',
    };
  }
  if (input.guestStatus === 'unknown') {
    return {
      ...base,
      applicable: false,
      mvdStatus: 'data_needed',
      officialChannel: input.receivingParty === 'hotel_operator' ? 'hotel_accounting' : 'gosuslugi',
      reason: 'Статус гостя неизвестен: пакет не готовится и не подаётся.',
    };
  }
  if (!FOREIGN_STATUSES.has(input.guestStatus)) {
    return {
      ...base,
      applicable: false,
      mvdStatus: 'not_required',
      officialChannel: 'not_applicable',
      reason: 'Основание учёта не подтверждено.',
    };
  }
  const hotelLike = input.lodgingKind === 'hotel' || input.lodgingKind === 'hostel' || input.receivingParty === 'hotel_operator';
  return {
    ...base,
    applicable: true,
    mvdStatus: 'not_started',
    officialChannel: hotelLike ? 'hotel_accounting' : 'gosuslugi',
    reason: hotelLike
      ? 'Применима гостиничная форма учёта. Официальный канал и сроки требуют правовой проверки.'
      : 'Применим уведомление о прибытии иностранного гражданина. Способ подачи и сроки требуют правовой проверки.',
  };
}

export function createRuMvdPacket(input: {
  bookingId: string;
  applicability: RuMvdApplicability;
  now: string;
  checkInDate: string;
  documentRefToken?: string;
}): RuMvdPacket {
  const journal = [{
    at: input.now,
    kind: 'applicability',
    message: input.applicability.reason,
  }];
  if (!input.applicability.applicable) {
    return {
      bookingId: input.bookingId,
      applicable: false,
      status: input.applicability.mvdStatus,
      officialChannel: input.applicability.officialChannel,
      prepared: false,
      validated: false,
      submitted: false,
      accepted: false,
      dueAt: null,
      sealed: null,
      journal,
    };
  }
  return {
    bookingId: input.bookingId,
    applicable: true,
    status: 'not_started',
    officialChannel: input.applicability.officialChannel,
    prepared: false,
    validated: false,
    submitted: false,
    accepted: false,
    dueAt: input.checkInDate,
    sealed: null,
    journal,
  };
}

export function prepareRuMvdPacket(packet: RuMvdPacket, now: string, documentRefToken: string): RuMvdPacket {
  if (!packet.applicable) return packet;
  if (packet.status === 'data_needed') return packet;
  return {
    ...packet,
    status: 'draft_ready',
    prepared: true,
    validated: false,
    sealed: {
      bookingId: packet.bookingId,
      containsPassport: true,
      storedInGuestMemory: false,
      fields: ['guest_status', 'stay_dates', 'receiving_party', 'document_ref_token'],
      documentRefToken,
    },
    journal: [...packet.journal, { at: now, kind: 'prepared', message: 'Черновик учёта подготовлен. Паспорт не записан в память гостя.' }],
  };
}

export function validateRuMvdPacket(packet: RuMvdPacket, now: string): RuMvdPacket {
  if (!packet.applicable || !packet.prepared || !packet.sealed) return packet;
  return {
    ...packet,
    status: 'export_ready',
    validated: true,
    journal: [...packet.journal, { at: now, kind: 'validated', message: 'Черновик проверен локально. Внешняя подача запрещена.' }],
  };
}

export function submitRuMvdPacket(): never {
  throw Object.assign(
    new Error('Подача в МВД, Госуслуги или гостиничный контур отключена до отдельного допуска и правовой проверки.'),
    { code: RU_MVD_EXTERNAL_SEND_DISABLED },
  );
}

export function legalReadinessFromMvd(input: {
  mvdStatus: MvdStatus;
  documentsVerified?: boolean;
  contractSigned?: boolean;
  depositSettled?: boolean;
  availabilityConflict?: boolean;
}): ReturnType<typeof computeGuestLegalReadiness> {
  return computeGuestLegalReadiness({
    documentsStatus: input.documentsVerified ? 'verified' : 'not_requested',
    contractStatus: input.contractSigned ? 'signed_manual' : 'not_started',
    depositStatus: input.depositSettled ? 'paid_manual' : 'not_requested',
    mvdStatus: input.mvdStatus,
    availabilityStatus: input.availabilityConflict ? 'confirmed_conflict' : 'no_conflict',
  });
}

export function assertSealedPayloadNotInGuestMemory(memoryText: string | null | undefined, packet: RuMvdPacket): boolean {
  if (!packet.sealed) return true;
  const haystack = String(memoryText ?? '');
  if (!haystack) return true;
  if (haystack.includes(packet.sealed.documentRefToken)) return false;
  return !/паспорт|passport|серия|номер документа/i.test(haystack);
}

export type { GuestLegalReadiness };
