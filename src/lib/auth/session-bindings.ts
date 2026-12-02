import type { SessionData } from '@/lib/auth';
import { loadUserById } from '@/lib/auth/credentials';

type MutableSession = SessionData & { save: () => Promise<void> };

export async function bindSessionToUser(
  session: MutableSession,
  userId: string,
  email: string,
): Promise<void> {
  const user = await loadUserById(userId);
  session.userId = userId;
  session.email = email;
  session.sessionGeneration = Number(user?.session_generation ?? 1);
  await session.save();
}