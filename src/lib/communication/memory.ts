import { communicationMemoryKey } from './reliability';
import { ConversationContext } from './types';

// In-memory store keyed by chatId
// Represents short-term memory for active conversations.
const memoryStore = new Map<number|string, ConversationContext>();

export function getContext(chatId: number): ConversationContext {
  const key=communicationMemoryKey(chatId);
  if (!memoryStore.has(key)) memoryStore.set(key, { lastMessageAt: new Date() });
  return memoryStore.get(key)!;
}

export function updateContext(chatId: number, updates: Partial<ConversationContext>): void {
  const ctx = getContext(chatId);
  memoryStore.set(communicationMemoryKey(chatId), { ...ctx, ...updates, lastMessageAt: new Date() });
}

export function clearContext(chatId: number): void {
  memoryStore.delete(communicationMemoryKey(chatId));
}
