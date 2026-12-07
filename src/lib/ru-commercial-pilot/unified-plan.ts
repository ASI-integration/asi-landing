/** One RU commercial product. Price and period are agreed per order, never inferred
 * from the old communications-only product or the international trial. */
export const RU_UNIFIED_PLAN_CODE = 'asi_global_unified_v1' as const;
export const RU_UNIFIED_PRODUCTS = [
  'location', 'guest_communications', 'booking_management', 'channel_manager',
] as const;
export const RU_UNIFIED_TITLE = 'Единая подписка ASI Global';
export const RU_UNIFIED_DESCRIPTION =
  'Location, коммуникации с гостями, управление бронированиями и Channel Manager — в одной подписке.';
export const RU_UNIFIED_PENDING =
  'Стоимость и условия подписки согласуются после пилота. Онлайн-оплата пока отключена.';
