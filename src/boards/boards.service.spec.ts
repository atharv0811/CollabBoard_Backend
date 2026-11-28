import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BoardsService } from './boards.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BoardAccessService } from './access/board-access.service.js';
import { BoardMembershipEvents } from './access/board-membership-events.js';
import { BoardOperationsService } from '../collaboration/board-operations.service.js';
import { OperationError } from '../collaboration/operation.errors.js';

describe('BoardsService', () => {
  let service: BoardsService;
  let prisma: {
    board: {
      findFirst: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
    };
  };

  let access: { requirePermission: ReturnType<typeof vi.fn> };
  let operations: { replaceDocument: ReturnType<typeof vi.fn> };
  let membershipEvents: { publish: ReturnType<typeof vi.fn> };

  const ownerId = 'owner-1';
  const boardId = '11111111-1111-4111-8111-111111111111';
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const updatedAt = new Date('2026-01-02T00:00:00.000Z');
  const document = { shapes: [] };

  const boardRow = {
    id: boardId,
    name: 'My Board',
    document,
    ownerId,
    createdAt,
    updatedAt,
  };
  const serialized = {
    ...boardRow,
    createdAt: createdAt.getTime(),
    updatedAt: updatedAt.getTime(),
  };

  beforeEach(() => {
    prisma = {
      board: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
      },
    };
    access = { requirePermission: vi.fn().mockResolvedValue('OWNER') };
    operations = { replaceDocument: vi.fn().mockResolvedValue({}) };
    membershipEvents = { publish: vi.fn() };
    service = new BoardsService(
      prisma as unknown as PrismaService,
      access as unknown as BoardAccessService,
      operations as unknown as BoardOperationsService,
      membershipEvents as unknown as BoardMembershipEvents,
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('createBoard', () => {
    it('normalizes the name, creates the board and serializes dates', async () => {
      prisma.board.findFirst.mockResolvedValue(null);
      prisma.board.create.mockResolvedValue(boardRow);

      const result = await service.createBoard(ownerId, {
        name: '  My   Board  ',
        document,
      });

      expect(prisma.board.findFirst).toHaveBeenCalledWith({
        where: {
          ownerId,
          name: { equals: 'My Board', mode: 'insensitive' },
        },
      });
      expect(prisma.board.create).toHaveBeenCalledWith({
        data: { name: 'My Board', document, ownerId },
      });
      expect(result).toEqual(serialized);
    });

    it('rejects an empty name', async () => {
      await expect(
        service.createBoard(ownerId, { name: '   ', document }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.board.create).not.toHaveBeenCalled();
    });

    it('rejects a name longer than 80 characters', async () => {
      await expect(
        service.createBoard(ownerId, { name: 'a'.repeat(81), document }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws ConflictException when the owner already has that name', async () => {
      prisma.board.findFirst.mockResolvedValue(boardRow);

      await expect(
        service.createBoard(ownerId, { name: 'my board', document }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.board.create).not.toHaveBeenCalled();
    });
  });

  describe('listBoards', () => {
    it('paginates owned and shared boards and returns metadata with the role', async () => {
      const row = {
        id: boardId,
        name: 'My Board',
        ownerId,
        createdAt,
        updatedAt,
      };
      prisma.board.findMany.mockResolvedValue([{ ...row, members: [] }]);
      prisma.board.count.mockResolvedValue(25);

      const result = await service.listBoards(ownerId, { page: 2, limit: 10 });

      const where = {
        OR: [{ ownerId }, { members: { some: { userId: ownerId } } }],
      };
      expect(prisma.board.findMany).toHaveBeenCalledWith({
        where,
        skip: 10,
        take: 10,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          name: true,
          ownerId: true,
          createdAt: true,
          updatedAt: true,
          members: {
            where: { userId: ownerId },
            select: { role: true },
            take: 1,
          },
        },
      });
      expect(prisma.board.count).toHaveBeenCalledWith({ where });
      expect(result).toEqual({
        boards: [
          {
            ...row,
            role: 'OWNER',
            createdAt: createdAt.getTime(),
            updatedAt: updatedAt.getTime(),
          },
        ],
        pagination: {
          page: 2,
          limit: 10,
          total: 25,
          totalPages: 3,
          hasNextPage: true,
          hasPreviousPage: true,
        },
      });
    });

    it('reports no previous or next page when there are no boards', async () => {
      prisma.board.findMany.mockResolvedValue([]);
      prisma.board.count.mockResolvedValue(0);

      const result = await service.listBoards(ownerId, { page: 1, limit: 10 });

      expect(result.boards).toEqual([]);
      expect(result.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      });
    });
  });

  describe('listBoards for collaborators', () => {
    it('reports the membership role for shared boards', async () => {
      prisma.board.findMany.mockResolvedValue([
        {
          id: boardId,
          name: 'Shared',
          ownerId: 'someone-else',
          createdAt,
          updatedAt,
          members: [{ role: 'VIEWER' }],
        },
      ]);
      prisma.board.count.mockResolvedValue(1);

      const result = await service.listBoards(ownerId, { page: 1, limit: 10 });

      expect(result.boards[0]).toMatchObject({ role: 'VIEWER' });
    });
  });

  describe('getBoard', () => {
    it('returns the serialized board with the caller role', async () => {
      prisma.board.findUnique.mockResolvedValue(boardRow);

      await expect(service.getBoard(ownerId, boardId)).resolves.toEqual({
        ...serialized,
        role: 'OWNER',
      });
      expect(access.requirePermission).toHaveBeenCalledWith(
        ownerId,
        boardId,
        'board.view',
      );
      expect(prisma.board.findUnique).toHaveBeenCalledWith({
        where: { id: boardId },
      });
    });

    it('returns the editor role to an editor', async () => {
      access.requirePermission.mockResolvedValue('EDITOR');
      prisma.board.findUnique.mockResolvedValue(boardRow);

      await expect(
        service.getBoard('editor-1', boardId),
      ).resolves.toMatchObject({ role: 'EDITOR' });
    });

    it('throws NotFoundException when the caller has no access', async () => {
      access.requirePermission.mockRejectedValue(new NotFoundException());

      await expect(
        service.getBoard('stranger', boardId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.board.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('deleteBoard', () => {
    it('deletes the board for the owner', async () => {
      prisma.board.deleteMany.mockResolvedValue({ count: 1 });

      await expect(service.deleteBoard(ownerId, boardId)).resolves.toEqual({
        message: 'Board deleted successfully',
      });
      expect(prisma.board.deleteMany).toHaveBeenCalledWith({
        where: { id: boardId, ownerId },
      });
      expect(access.requirePermission).toHaveBeenCalledWith(
        ownerId,
        boardId,
        'board.delete',
      );
      expect(membershipEvents.publish).toHaveBeenCalledWith({
        kind: 'board-deleted',
        boardId,
      });
    });

    it('refuses editors and viewers', async () => {
      access.requirePermission.mockRejectedValue(new ForbiddenException());

      await expect(
        service.deleteBoard('editor-1', boardId),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.board.deleteMany).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when nothing was deleted', async () => {
      prisma.board.deleteMany.mockResolvedValue({ count: 0 });

      await expect(
        service.deleteBoard(ownerId, boardId),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('renameBoard', () => {
    it('renames the board and returns the updated board', async () => {
      const renamed = { ...boardRow, name: 'New Name' };
      prisma.board.findFirst
        .mockResolvedValueOnce(boardRow)
        .mockResolvedValueOnce(null);
      prisma.board.findUnique.mockResolvedValue(renamed);
      prisma.board.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.renameBoard(
        ownerId,
        boardId,
        '  New   Name ',
      );

      expect(prisma.board.findFirst).toHaveBeenNthCalledWith(2, {
        where: {
          ownerId,
          id: { not: boardId },
          name: { equals: 'New Name', mode: 'insensitive' },
        },
      });
      expect(prisma.board.updateMany).toHaveBeenCalledWith({
        where: { id: boardId, ownerId },
        data: { name: 'New Name' },
      });
      expect(result).toEqual({
        ...serialized,
        name: 'New Name',
        role: 'OWNER',
      });
      expect(access.requirePermission).toHaveBeenCalledWith(
        ownerId,
        boardId,
        'board.rename',
      );
    });

    it('refuses editors and viewers', async () => {
      access.requirePermission.mockRejectedValue(new ForbiddenException());

      await expect(
        service.renameBoard('editor-1', boardId, 'New'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.board.updateMany).not.toHaveBeenCalled();
    });

    it('rejects an invalid name without touching the database', async () => {
      await expect(
        service.renameBoard(ownerId, boardId, '   '),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.renameBoard(ownerId, boardId, 'a'.repeat(81)),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.board.findFirst).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the board is not found', async () => {
      prisma.board.findFirst.mockResolvedValue(null);

      await expect(
        service.renameBoard(ownerId, boardId, 'New'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.board.updateMany).not.toHaveBeenCalled();
    });

    it('throws ConflictException when another board has the name', async () => {
      prisma.board.findFirst
        .mockResolvedValueOnce(boardRow)
        .mockResolvedValueOnce({ ...boardRow, id: 'other' });

      await expect(
        service.renameBoard(ownerId, boardId, 'Taken'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.board.updateMany).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the update affects no rows', async () => {
      prisma.board.findFirst
        .mockResolvedValueOnce(boardRow)
        .mockResolvedValueOnce(null);
      prisma.board.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.renameBoard(ownerId, boardId, 'New'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('updateDocument', () => {
    it('replaces the document through the operation service and returns the board', async () => {
      const newDocument = { elements: [], viewport: { x: 0, y: 0, zoom: 1 } };
      prisma.board.findUnique.mockResolvedValue({
        ...boardRow,
        document: newDocument,
      });

      const result = await service.updateDocument(
        ownerId,
        boardId,
        newDocument,
        4,
      );

      expect(operations.replaceDocument).toHaveBeenCalledWith(
        ownerId,
        boardId,
        newDocument,
        4,
      );
      expect(result).toEqual({
        ...serialized,
        document: newDocument,
        role: 'OWNER',
      });
    });

    it('maps a stale base revision to a conflict', async () => {
      operations.replaceDocument.mockRejectedValue(
        new OperationError('BASE_REVISION_MISMATCH', 'stale'),
      );

      await expect(
        service.updateDocument(ownerId, boardId, document),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('maps invalid documents to a bad request', async () => {
      operations.replaceDocument.mockRejectedValue(
        new OperationError('INVALID_PAYLOAD', 'bad'),
      );

      await expect(
        service.updateDocument(ownerId, boardId, document),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('propagates authorization failures', async () => {
      operations.replaceDocument.mockRejectedValue(new NotFoundException());

      await expect(
        service.updateDocument('stranger', boardId, document),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
