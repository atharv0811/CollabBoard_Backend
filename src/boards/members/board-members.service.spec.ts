import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BoardAccessService } from '../access/board-access.service.js';
import { BoardMembershipEvents } from '../access/board-membership-events.js';
import { BoardMembersService } from './board-members.service.js';

describe('BoardMembersService', () => {
  let service: BoardMembersService;
  let prisma: {
    board: { findUnique: ReturnType<typeof vi.fn> };
    user: { findFirst: ReturnType<typeof vi.fn> };
    boardMember: {
      create: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
    };
  };
  let access: { requirePermission: ReturnType<typeof vi.fn> };
  let events: { publish: ReturnType<typeof vi.fn> };

  const boardId = '11111111-1111-4111-8111-111111111111';
  const ownerId = '22222222-2222-4222-8222-222222222222';
  const guestId = '33333333-3333-4333-8333-333333333333';
  const guest = {
    id: guestId,
    name: 'Guest',
    email: 'guest@example.com',
    avatarUrl: null,
  };
  const owner = {
    id: ownerId,
    name: 'Owner',
    email: 'owner@example.com',
    avatarUrl: null,
  };

  beforeEach(() => {
    prisma = {
      board: { findUnique: vi.fn() },
      user: { findFirst: vi.fn() },
      boardMember: {
        create: vi.fn(),
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
      },
    };
    access = { requirePermission: vi.fn().mockResolvedValue('OWNER') };
    events = { publish: vi.fn() };
    service = new BoardMembersService(
      prisma as unknown as PrismaService,
      access as unknown as BoardAccessService,
      events as unknown as BoardMembershipEvents,
    );
  });

  describe('list', () => {
    const board = {
      owner,
      members: [{ role: 'VIEWER', user: guest }],
    };

    it('lists the owner first and includes emails for the owner', async () => {
      prisma.board.findUnique.mockResolvedValue(board);

      const result = await service.list(ownerId, boardId);

      expect(access.requirePermission).toHaveBeenCalledWith(
        ownerId,
        boardId,
        'board.view',
      );
      expect(result.members).toEqual([
        {
          userId: ownerId,
          name: 'Owner',
          email: 'owner@example.com',
          avatarUrl: null,
          role: 'OWNER',
        },
        {
          userId: guestId,
          name: 'Guest',
          email: 'guest@example.com',
          avatarUrl: null,
          role: 'VIEWER',
        },
      ]);
    });

    it('hides emails from non-owners', async () => {
      access.requirePermission.mockResolvedValue('VIEWER');
      prisma.board.findUnique.mockResolvedValue(board);

      const result = await service.list(guestId, boardId);

      for (const member of result.members)
        expect(member).not.toHaveProperty('email');
    });

    it('does not reveal boards the caller cannot access', async () => {
      access.requirePermission.mockRejectedValue(new NotFoundException());

      await expect(service.list('stranger', boardId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.board.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('add', () => {
    beforeEach(() => {
      prisma.user.findFirst.mockResolvedValue(guest);
      prisma.board.findUnique.mockResolvedValue({ ownerId });
      prisma.boardMember.create.mockResolvedValue({});
    });

    it('adds an existing user as an editor by default', async () => {
      const result = await service.add(ownerId, boardId, ' Guest@Example.com ');

      expect(access.requirePermission).toHaveBeenCalledWith(
        ownerId,
        boardId,
        'members.manage',
      );
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { email: { equals: 'Guest@Example.com', mode: 'insensitive' } },
        select: { id: true, name: true, email: true, avatarUrl: true },
      });
      expect(prisma.boardMember.create).toHaveBeenCalledWith({
        data: { boardId, userId: guestId, role: 'EDITOR' },
      });
      expect(events.publish).toHaveBeenCalledWith({
        kind: 'role-changed',
        boardId,
        userId: guestId,
        role: 'EDITOR',
      });
      expect(result).toMatchObject({ userId: guestId, role: 'EDITOR' });
    });

    it('supports adding viewers', async () => {
      await service.add(ownerId, boardId, guest.email, 'VIEWER');
      expect(prisma.boardMember.create).toHaveBeenCalledWith({
        data: { boardId, userId: guestId, role: 'VIEWER' },
      });
    });

    it('rejects editors and viewers trying to manage members', async () => {
      access.requirePermission.mockRejectedValue(new ForbiddenException());

      await expect(
        service.add(guestId, boardId, 'x@example.com'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
      expect(prisma.boardMember.create).not.toHaveBeenCalled();
    });

    it('rejects unknown emails', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.add(ownerId, boardId, 'nobody@example.com'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('prevents the owner from being added as a collaborator', async () => {
      prisma.user.findFirst.mockResolvedValue(owner);

      await expect(
        service.add(ownerId, boardId, owner.email),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.boardMember.create).not.toHaveBeenCalled();
    });

    it('prevents duplicate memberships', async () => {
      prisma.boardMember.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(
        service.add(ownerId, boardId, guest.email),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(events.publish).not.toHaveBeenCalled();
    });
  });

  describe('updateRole', () => {
    it('changes the role and notifies realtime clients', async () => {
      prisma.boardMember.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.updateRole(ownerId, boardId, guestId, 'VIEWER'),
      ).resolves.toEqual({
        userId: guestId,
        role: 'VIEWER',
      });
      expect(prisma.boardMember.updateMany).toHaveBeenCalledWith({
        where: { boardId, userId: guestId },
        data: { role: 'VIEWER' },
      });
      expect(events.publish).toHaveBeenCalledWith({
        kind: 'role-changed',
        boardId,
        userId: guestId,
        role: 'VIEWER',
      });
    });

    it('404s when the target is not a collaborator', async () => {
      prisma.boardMember.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateRole(ownerId, boardId, guestId, 'VIEWER'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is owner-only', async () => {
      access.requirePermission.mockRejectedValue(new ForbiddenException());

      await expect(
        service.updateRole(guestId, boardId, guestId, 'EDITOR'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.boardMember.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('removes the collaborator and revokes realtime access', async () => {
      prisma.boardMember.deleteMany.mockResolvedValue({ count: 1 });

      await service.remove(ownerId, boardId, guestId);

      expect(prisma.boardMember.deleteMany).toHaveBeenCalledWith({
        where: { boardId, userId: guestId },
      });
      expect(events.publish).toHaveBeenCalledWith({
        kind: 'revoked',
        boardId,
        userId: guestId,
      });
    });

    it('404s when the target is not a collaborator', async () => {
      prisma.boardMember.deleteMany.mockResolvedValue({ count: 0 });

      await expect(
        service.remove(ownerId, boardId, guestId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(events.publish).not.toHaveBeenCalled();
    });

    it('is owner-only', async () => {
      access.requirePermission.mockRejectedValue(new ForbiddenException());

      await expect(
        service.remove(guestId, boardId, ownerId),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.boardMember.deleteMany).not.toHaveBeenCalled();
    });
  });
});
