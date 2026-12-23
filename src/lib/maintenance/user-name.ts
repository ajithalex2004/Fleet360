import type { Prisma } from '@prisma/client';

/** The signed-in user's name as history and checklists show it; null when unknown. */
export async function userName(tx: Prisma.TransactionClient, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const user = await tx.user.findFirst({ where: { id: userId }, select: { firstName: true, lastName: true, username: true } });
  return [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.username || null;
}
