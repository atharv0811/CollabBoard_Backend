import { Injectable } from '@nestjs/common';
import type { AuthenticatedSocketUser } from '../security/socket-auth.service.js';

export const PRESENCE_TONES = ['amber', 'rose', 'sky', 'lime', 'teal'] as const;
export type PresenceTone = (typeof PRESENCE_TONES)[number];

export interface PresenceUser {
  userId: string;
  name: string;
  avatarUrl: string | null;
  tone: PresenceTone;
}

export const toneFor = (userId: string): PresenceTone => {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PRESENCE_TONES[hash % PRESENCE_TONES.length]!;
};

@Injectable()
export class PresenceService {
  private readonly boards = new Map<string, Map<string, PresenceUser>>();

  join(boardId: string, socketId: string, user: AuthenticatedSocketUser) {
    let sockets = this.boards.get(boardId);
    if (!sockets) {
      sockets = new Map();
      this.boards.set(boardId, sockets);
    }
    const alreadyPresent = [...sockets.values()].some(
      (entry) => entry.userId === user.id,
    );
    const presence: PresenceUser = {
      userId: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      tone: toneFor(user.id),
    };
    sockets.set(socketId, presence);
    return { presence, firstForUser: !alreadyPresent };
  }

  leave(boardId: string, socketId: string) {
    const sockets = this.boards.get(boardId);
    const presence = sockets?.get(socketId);
    if (!sockets || !presence) return null;
    sockets.delete(socketId);
    if (sockets.size === 0) this.boards.delete(boardId);
    const lastForUser = ![...sockets.values()].some(
      (entry) => entry.userId === presence.userId,
    );
    return { presence, lastForUser };
  }

  list(boardId: string): PresenceUser[] {
    const unique = new Map<string, PresenceUser>();
    for (const presence of this.boards.get(boardId)?.values() ?? []) {
      unique.set(presence.userId, presence);
    }
    return [...unique.values()];
  }

  socketIdsOf(boardId: string, userId?: string): string[] {
    const sockets = this.boards.get(boardId);
    if (!sockets) return [];
    return [...sockets.entries()]
      .filter(
        ([, presence]) => userId === undefined || presence.userId === userId,
      )
      .map(([socketId]) => socketId);
  }
}
