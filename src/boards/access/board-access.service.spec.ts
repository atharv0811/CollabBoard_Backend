import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { BoardAccessService } from './board-access.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  roleCan,
  type BoardAccessRole,
  type BoardPermission,
} from './board-access.types.js';

describe('BoardAccessService', () => {
  let service: BoardAccessService;
  let prisma: { board: { findUnique: ReturnType<typeof vi.fn> } };

  const boardId = '11111111-1111-4111-8111-111111111111';

  const boardFor = (ownerId: string, memberRole?: 'EDITOR' | 'VIEWER') => ({
    ownerId,
    members: memberRole ? [{ role: memberRole }] : [],
  });

  beforeEach(() => {
    prisma = { board: { findUnique: vi.fn() } };
    service = new BoardAccessService(prisma as unknown as PrismaService);
  });

  describe('getRole', () => {
    it('returns OWNER for the board owner', async () => {
      prisma.board.findUnique.mockResolvedValue(boardFor('owner'));
      await expect(service.getRole('owner', boardId)).resolves.toBe('OWNER');
    });

    it('returns the membership role for collaborators', async () => {
      prisma.board.findUnique.mockResolvedValue(boardFor('owner', 'EDITOR'));
      await expect(service.getRole('editor', boardId)).resolves.toBe('EDITOR');

      prisma.board.findUnique.mockResolvedValue(boardFor('owner', 'VIEWER'));
      await expect(service.getRole('viewer', boardId)).resolves.toBe('VIEWER');
    });

    it('returns null for strangers and for missing boards', async () => {
      prisma.board.findUnique.mockResolvedValue(boardFor('owner'));
      await expect(service.getRole('stranger', boardId)).resolves.toBeNull();

      prisma.board.findUnique.mockResolvedValue(null);
      await expect(service.getRole('owner', boardId)).resolves.toBeNull();
    });

    it('queries membership for the requesting user only', async () => {
      prisma.board.findUnique.mockResolvedValue(boardFor('owner'));
      await service.getRole('someone', boardId);

      expect(prisma.board.findUnique).toHaveBeenCalledWith({
        where: { id: boardId },
        select: {
          ownerId: true,
          members: {
            where: { userId: 'someone' },
            select: { role: true },
            take: 1,
          },
        },
      });
    });
  });

  describe('requirePermission', () => {
    it('answers strangers and missing boards identically so existence is not exposed', async () => {
      prisma.board.findUnique.mockResolvedValueOnce(boardFor('owner'));
      const stranger = await service
        .requirePermission('stranger', boardId, 'board.view')
        .catch((error: unknown) => error);

      prisma.board.findUnique.mockResolvedValueOnce(null);
      const missing = await service
        .requirePermission('stranger', boardId, 'board.view')
        .catch((error: unknown) => error);

      expect(stranger).toBeInstanceOf(NotFoundException);
      expect(missing).toBeInstanceOf(NotFoundException);
      expect((stranger as Error).message).toBe((missing as Error).message);
    });

    it('rejects collaborators who lack the permission with 403', async () => {
      prisma.board.findUnique.mockResolvedValue(boardFor('owner', 'VIEWER'));
      await expect(
        service.requirePermission('viewer', boardId, 'elements.edit'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      prisma.board.findUnique.mockResolvedValue(boardFor('owner', 'EDITOR'));
      await expect(
        service.requirePermission('editor', boardId, 'members.manage'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns the role when the permission is granted', async () => {
      prisma.board.findUnique.mockResolvedValue(boardFor('owner', 'EDITOR'));
      await expect(
        service.requirePermission('editor', boardId, 'elements.edit'),
      ).resolves.toBe('EDITOR');
    });
  });

  describe('permission matrix', () => {
    const matrix: Record<BoardPermission, Record<BoardAccessRole, boolean>> = {
      'board.view': { OWNER: true, EDITOR: true, VIEWER: true },
      'elements.edit': { OWNER: true, EDITOR: true, VIEWER: false },
      'board.rename': { OWNER: true, EDITOR: false, VIEWER: false },
      'board.delete': { OWNER: true, EDITOR: false, VIEWER: false },
      'members.manage': { OWNER: true, EDITOR: false, VIEWER: false },
    };

    for (const [permission, roles] of Object.entries(matrix)) {
      for (const [role, allowed] of Object.entries(roles)) {
        it(`${role} ${allowed ? 'can' : 'cannot'} ${permission}`, () => {
          expect(
            roleCan(role as BoardAccessRole, permission as BoardPermission),
          ).toBe(allowed);
        });
      }
    }
  });
});
