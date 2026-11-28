import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  BoardOperationsService,
  MAX_REPLAY_EVENTS,
} from './board-operations.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BoardAccessService } from '../boards/access/board-access.service.js';
import { OperationError } from './operation.errors.js';

const style = { strokeWidth: 2, fill: 'transparent' };
const rect = (id: string, x = 0) => ({
  id,
  type: 'rectangle',
  style,
  x,
  y: 0,
  width: 10,
  height: 10,
});

const boardId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const otherUserId = '33333333-3333-4333-8333-333333333333';
const eventId = '44444444-4444-4444-8444-444444444444';

describe('BoardOperationsService', () => {
  let service: BoardOperationsService;
  let access: { requirePermission: ReturnType<typeof vi.fn> };
  let tx: {
    $queryRaw: ReturnType<typeof vi.fn>;
    boardEvent: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    board: { updateMany: ReturnType<typeof vi.fn> };
  };
  let prisma: {
    $transaction: ReturnType<typeof vi.fn>;
    boardEvent: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    board: { findUnique: ReturnType<typeof vi.fn> };
  };

  const storedEvent = (
    revision: number,
    type = 'element.created',
    user = userId,
  ) => ({
    boardId,
    eventId: `evt-${revision}`,
    revision,
    userId: user,
    type,
    payload: {},
    createdAt: new Date(1000 + revision),
  });

  beforeEach(() => {
    access = { requirePermission: vi.fn().mockResolvedValue('EDITOR') };
    tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValue([
          {
            document: { elements: [], viewport: { x: 0, y: 0, zoom: 1 } },
            version: 4,
          },
        ]),
      boardEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ ...data, createdAt: new Date(5000) }),
          ),
      },
      board: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    prisma = {
      $transaction: vi
        .fn()
        .mockImplementation((work: (client: typeof tx) => unknown) => work(tx)),
      boardEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn(),
      },
      board: { findUnique: vi.fn() },
    };
    service = new BoardOperationsService(
      prisma as unknown as PrismaService,
      access as unknown as BoardAccessService,
    );
  });

  describe('submit', () => {
    it('applies the operation, increments the revision and persists document and event in one transaction', async () => {
      const accepted: number[] = [];
      service.accepted.subscribe((operation) =>
        accepted.push(operation.revision),
      );

      const result = await service.submit(
        userId,
        boardId,
        eventId,
        'element.created',
        {
          elements: [rect('a')],
        },
      );

      expect(access.requirePermission).toHaveBeenCalledWith(
        userId,
        boardId,
        'elements.edit',
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.board.updateMany).toHaveBeenCalledWith({
        where: { id: boardId, version: 4 },
        data: {
          document: {
            elements: [rect('a')],
            viewport: { x: 0, y: 0, zoom: 1 },
          },
          version: 5,
        },
      });
      expect(tx.boardEvent.create).toHaveBeenCalledWith({
        data: {
          boardId,
          eventId,
          revision: 5,
          userId,
          type: 'element.created',
          payload: { elements: [rect('a')] },
        },
      });
      expect(result.duplicate).toBe(false);
      expect(result.operation.revision).toBe(5);
      expect(accepted).toEqual([5]);
    });

    it('locks the board row so concurrent operations are serialized', async () => {
      await service.submit(userId, boardId, eventId, 'element.created', {
        elements: [rect('a')],
      });

      const [strings] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray];
      expect(strings.join('?')).toContain('FOR UPDATE');
    });

    it('returns the previously accepted result for a duplicate eventId without re-applying or re-broadcasting', async () => {
      const accepted: number[] = [];
      service.accepted.subscribe((operation) =>
        accepted.push(operation.revision),
      );
      prisma.boardEvent.findUnique.mockResolvedValue(storedEvent(3));

      const result = await service.submit(
        userId,
        boardId,
        eventId,
        'element.created',
        {
          elements: [rect('a')],
        },
      );

      expect(result).toMatchObject({
        duplicate: true,
        operation: { revision: 3 },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(accepted).toEqual([]);
    });

    it('detects a duplicate that was committed while waiting for the board lock', async () => {
      tx.boardEvent.findUnique.mockResolvedValue(storedEvent(5));

      const result = await service.submit(
        userId,
        boardId,
        eventId,
        'element.created',
        {
          elements: [rect('a')],
        },
      );

      expect(result.duplicate).toBe(true);
      expect(tx.board.updateMany).not.toHaveBeenCalled();
      expect(tx.boardEvent.create).not.toHaveBeenCalled();
    });

    it("does not replay another user's event id", async () => {
      prisma.boardEvent.findUnique.mockResolvedValue(
        storedEvent(3, 'element.created', otherUserId),
      );

      await expect(
        service.submit(userId, boardId, eventId, 'element.created', {
          elements: [rect('a')],
        }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_EVENT_ID' });
    });

    it('rejects viewers before touching the database', async () => {
      access.requirePermission.mockRejectedValue(new ForbiddenException());

      await expect(
        service.submit(userId, boardId, eventId, 'element.created', {
          elements: [rect('a')],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('hides boards from users without access', async () => {
      access.requirePermission.mockRejectedValue(new NotFoundException());

      await expect(
        service.submit(userId, boardId, eventId, 'element.deleted', {
          elementIds: ['a'],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects malformed operations without opening a transaction', async () => {
      await expect(
        service.submit(userId, boardId, eventId, 'element.updated', {
          elements: [{ id: 'a' }],
        }),
      ).rejects.toBeInstanceOf(OperationError);
      await expect(
        service.submit(userId, boardId, eventId, 'board.rename', { name: 'x' }),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects semantically invalid operations and leaves the board untouched', async () => {
      await expect(
        service.submit(userId, boardId, eventId, 'element.updated', {
          elements: [rect('ghost')],
        }),
      ).rejects.toMatchObject({ code: 'ELEMENT_NOT_FOUND' });

      expect(tx.board.updateMany).not.toHaveBeenCalled();
      expect(tx.boardEvent.create).not.toHaveBeenCalled();
    });

    it('fails the transaction if the revision changed underneath it', async () => {
      tx.board.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.submit(userId, boardId, eventId, 'element.created', {
          elements: [rect('a')],
        }),
      ).rejects.toThrow('revision changed');
      expect(tx.boardEvent.create).not.toHaveBeenCalled();
    });

    it('404s when the board disappears before the lock is acquired', async () => {
      tx.$queryRaw.mockResolvedValue([]);

      await expect(
        service.submit(userId, boardId, eventId, 'element.created', {
          elements: [rect('a')],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('replaceDocument', () => {
    const document = {
      elements: [rect('a')],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    it('only replaces a legacy board that has no collaborative revisions', async () => {
      await expect(
        service.replaceDocument(userId, boardId, document),
      ).rejects.toMatchObject({
        code: 'BASE_REVISION_MISMATCH',
      });
      expect(tx.board.updateMany).not.toHaveBeenCalled();
    });

    it('replaces the document at the expected revision and records a document.replaced event', async () => {
      const result = await service.replaceDocument(
        userId,
        boardId,
        document,
        4,
      );

      expect(result.operation).toMatchObject({
        revision: 5,
        type: 'document.replaced',
      });
      expect(tx.board.updateMany).toHaveBeenCalledWith({
        where: { id: boardId, version: 4 },
        data: { document, version: 5 },
      });
    });

    it('validates the replacement document', async () => {
      await expect(
        service.replaceDocument(
          userId,
          boardId,
          { elements: [{ type: 'rectangle' }] },
          4,
        ),
      ).rejects.toBeInstanceOf(OperationError);
    });
  });

  describe('syncFrom', () => {
    const snapshot = (version: number) => ({
      document: { elements: [rect('a')], viewport: { x: 0, y: 0, zoom: 1 } },
      version,
    });

    it('returns a snapshot when the client has no revision', async () => {
      prisma.board.findUnique.mockResolvedValue(snapshot(7));

      const sync = await service.syncFrom(boardId);

      expect(sync).toMatchObject({ type: 'snapshot', revision: 7 });
      expect(prisma.boardEvent.findMany).not.toHaveBeenCalled();
    });

    it('returns no events when the client is already current', async () => {
      prisma.board.findUnique.mockResolvedValue(snapshot(7));

      await expect(service.syncFrom(boardId, 7)).resolves.toEqual({
        type: 'events',
        revision: 7,
        events: [],
      });
    });

    it('returns the missing contiguous events when history is sufficient', async () => {
      prisma.board.findUnique.mockResolvedValue(snapshot(7));
      prisma.boardEvent.findMany.mockResolvedValue([
        storedEvent(6),
        storedEvent(7),
      ]);

      const sync = await service.syncFrom(boardId, 5);

      expect(sync.type).toBe('events');
      expect(
        sync.type === 'events' && sync.events.map((event) => event.revision),
      ).toEqual([6, 7]);
      expect(prisma.boardEvent.findMany).toHaveBeenCalledWith({
        where: { boardId, revision: { gt: 5, lte: 7 } },
        orderBy: { revision: 'asc' },
        take: 2,
      });
    });

    it('falls back to a snapshot when the history has a gap', async () => {
      prisma.board.findUnique.mockResolvedValue(snapshot(7));
      prisma.boardEvent.findMany.mockResolvedValue([storedEvent(7)]);

      await expect(service.syncFrom(boardId, 5)).resolves.toMatchObject({
        type: 'snapshot',
      });

      prisma.boardEvent.findMany.mockResolvedValue([
        storedEvent(6),
        storedEvent(8),
      ]);
      await expect(service.syncFrom(boardId, 5)).resolves.toMatchObject({
        type: 'snapshot',
      });
    });

    it('falls back to a snapshot when the gap is larger than the replay limit', async () => {
      prisma.board.findUnique.mockResolvedValue(
        snapshot(MAX_REPLAY_EVENTS + 10),
      );

      await expect(service.syncFrom(boardId, 1)).resolves.toMatchObject({
        type: 'snapshot',
      });
      expect(prisma.boardEvent.findMany).not.toHaveBeenCalled();
    });

    it('falls back to a snapshot when the client claims a revision from the future', async () => {
      prisma.board.findUnique.mockResolvedValue(snapshot(7));

      await expect(service.syncFrom(boardId, 99)).resolves.toMatchObject({
        type: 'snapshot',
      });
    });

    it('falls back to a snapshot when a full-document replacement is in the range', async () => {
      prisma.board.findUnique.mockResolvedValue(snapshot(7));
      prisma.boardEvent.findMany.mockResolvedValue([
        storedEvent(6, 'document.replaced'),
        storedEvent(7),
      ]);

      await expect(service.syncFrom(boardId, 5)).resolves.toMatchObject({
        type: 'snapshot',
      });
    });

    it('404s for missing boards', async () => {
      prisma.board.findUnique.mockResolvedValue(null);

      await expect(service.syncFrom(boardId, 1)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
