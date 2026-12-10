import type { VerifiedInboundScope } from './identity-binding';
import type { VkCallbackPayload } from './channels/vk';
import type { MaxWebhookPayload } from './channels/max';

function account(value: string | undefined): string | null {
  const id = value?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null;
}

function positiveId(value: unknown): string | null {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const id = String(value);
  return /^[1-9]\d{0,18}$/.test(id) ? id : null;
}

/** Only after callback secret verification. One dedicated community credential
 * set per deployment. The owner provisions the account mapping server-side.
 * Never infer tenancy from sender, message, metadata, or a global contact. */
export function verifiedVkGuestScope(payload: VkCallbackPayload): VerifiedInboundScope | null {
  const accountId = account(process.env.ASI_VK_ACCOUNT_ID);
  const group = positiveId(process.env.VK_GROUP_ID);
  const message = payload.object?.message;
  const actor = positiveId(message?.from_id);
  if (!accountId || !group || positiveId(payload.group_id) !== group
      || !actor || positiveId(message?.peer_id) !== actor) return null;
  return { accountId, authenticatedExternalRef: actor };
}

/** Only after MAX webhook secret verification. One dedicated bot credential
 * set per deployment. Reject group/channel messages and fallback recipient IDs.
 * MAX Message.recipient.chat_type is documented as chat/channel/dialog. */
export function verifiedMaxGuestScope(payload: MaxWebhookPayload): VerifiedInboundScope | null {
  const accountId = account(process.env.ASI_MAX_ACCOUNT_ID);
  const message = payload.message ?? payload.object?.message;
  const actor = positiveId(message?.sender?.user_id);
  if (!accountId || !actor || message?.sender?.is_bot !== false
      || message.recipient?.chat_type !== 'dialog') return null;
  const chat = positiveId(message.recipient.chat_id);
  if (!chat) return null;
  // Normalize only the same actor/dialog that was authenticated. Reject aliases
  // that would otherwise take precedence in the generic adapter.
  if ((message.chat_id != null && positiveId(message.chat_id) !== chat)
      || (message.chat?.chat_id != null && positiveId(message.chat.chat_id) !== chat)
      || (message.chat?.id != null && positiveId(message.chat.id) !== chat)) return null;
  return { accountId, authenticatedExternalRef: actor };
}
