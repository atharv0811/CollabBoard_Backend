import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Subject } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { BoardAccessService } from '../boards/access/board-access.service.js';
import {
  applyElementOperation,
  DOCUMENT_REPLACED,
  parseElementOperation,
  parseFullDocument,
  readStoredDocument,
  type BoardDocumentData,
} from './board-document.js';
import { OperationError } from './operation.errors.js';

export const MAX_REPLAY_EVENTS = 500;

export interface AcceptedOperation {
  boardId: string;
  eventId: string;
  revision: number;
  userId: string;
  type: string;
  payload: Prisma.JsonValue;
  createdAt: number;
}

export interface SubmitResult {
  operation: AcceptedOperation;
  duplicate: boolean;
}

export type BoardSync =
  | { type: 'snapshot'; revision: number; document: BoardDocumentData }
  | { type: 'events'; revision: number; events: AcceptedOperation[] };

interface LockedBoardRow {
  document: Prisma.JsonValue;
  version: number;
}

type EventRow = {
  boardId: string;
  eventId: string;
  revision: number;
  userId: string;
  type: string;
  payload: Prisma.JsonValue;
  createdAt: Date;
};

const toAccepted = (row: EventRow): AcceptedOperation => ({
  boardId: row.boardId,
  eventId: row.eventId,
  revision: row.revision,
  userId: row.userId,
  type: row.type,
  payload: row.payload,
  createdAt: row.createdAt.getTime(),
});

@Injectable()
export class BoardOperationsService {
  readonly accepted = new Subject<AcceptedOperation>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BoardAccessService,
  ) {}

  async submit(
    userId: string,
    boardId: string,
    eventId: string,
    type: string,
    payload: unknown,
  ): Promise<SubmitResult> {
    await this.access.requirePermission(userId, boardId, 'elements.edit');

    const operation = parseElementOperation(type, payload);

    const previous = await this.findDuplicate(
      this.prisma,
      boardId,
      eventId,
      userId,
    );
    if (previous) return { operation: previous, duplicate: true };

    const result = await this.commit(
      boardId,
      userId,
      eventId,
      type,
      (document) => ({
        document: applyElementOperation(document, operation),
        payload: (operation.type === 'element.deleted'
          ? { elementIds: operation.elementIds }
          : {
              elements: operation.elements,
            }) as unknown as Prisma.InputJsonValue,
      }),
    );

    if (!result.duplicate) this.accepted.next(result.operation);
    return result;
  }

  async replaceDocument(
    userId: string,
    boardId: string,
    rawDocument: unknown,
    baseRevision?: number,
  ): Promise<SubmitResult> {
    await this.access.requirePermission(userId, boardId, 'elements.edit');

    const replacement = parseFullDocument(rawDocument);

    const result = await this.commit(
      boardId,
      userId,
      randomUUID(),
      DOCUMENT_REPLACED,
      () => ({ document: replacement, payload: {} }),
      baseRevision ?? 0,
    );

    this.accepted.next(result.operation);
    return result;
  }

  async getSnapshot(
    boardId: string,
  ): Promise<Extract<BoardSync, { type: 'snapshot' }>> {
    const board = await this.prisma.board.findUnique({
      where: { id: boardId },
      select: { document: true, version: true },
    });
    if (!board) throw new NotFoundException('Board not found');
    return {
      type: 'snapshot',
      revision: board.version,
      document: readStoredDocument(board.document),
    };
  }

  async syncFrom(boardId: string, afterRevision?: number): Promise<BoardSync> {
    const snapshot = await this.getSnapshot(boardId);

    if (
      afterRevision === undefined ||
      afterRevision < 0 ||
      afterRevision > snapshot.revision
    ) {
      return snapshot;
    }
    if (afterRevision === snapshot.revision) {
      return { type: 'events', revision: snapshot.revision, events: [] };
    }

    const gap = snapshot.revision - afterRevision;
    if (gap > MAX_REPLAY_EVENTS) return snapshot;

    const rows = await this.prisma.boardEvent.findMany({
      where: {
        boardId,
        revision: { gt: afterRevision, lte: snapshot.revision },
      },
      orderBy: { revision: 'asc' },
      take: gap,
    });

    const contiguous = rows.every(
      (row, index) => row.revision === afterRevision + index + 1,
    );
    if (
      rows.length !== gap ||
      !contiguous ||
      rows.some((row) => row.type === DOCUMENT_REPLACED)
    ) {
      return snapshot;
    }

    return {
      type: 'events',
      revision: snapshot.revision,
      events: rows.map(toAccepted),
    };
  }

  private async findDuplicate(
    client: Pick<PrismaService, 'boardEvent'> | Prisma.TransactionClient,
    boardId: string,
    eventId: string,
    userId: string,
  ): Promise<AcceptedOperation | null> {
    const existing = await client.boardEvent.findUnique({
      where: { boardId_eventId: { boardId, eventId } },
    });
    if (!existing) return null;
    if (existing.userId !== userId) {
      throw new OperationError(
        'DUPLICATE_EVENT_ID',
        'Event id is already in use',
      );
    }
    return toAccepted(existing);
  }

  private commit(
    boardId: string,
    userId: string,
    eventId: string,
    type: string,
    build: (document: BoardDocumentData) => {
      document: BoardDocumentData;
      payload: Prisma.InputJsonValue;
    },
    expectedRevision?: number,
  ): Promise<SubmitResult> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<LockedBoardRow[]>`
        SELECT "document", "version" FROM "Board"
        WHERE "id" = ${boardId}::uuid
        FOR UPDATE
      `;
      const board = rows[0];
      if (!board) throw new NotFoundException('Board not found');

      const previous = await this.findDuplicate(tx, boardId, eventId, userId);
      if (previous) return { operation: previous, duplicate: true };

      if (
        expectedRevision !== undefined &&
        board.version !== expectedRevision
      ) {
        throw new OperationError(
          'BASE_REVISION_MISMATCH',
          'The board has changed since this document was loaded',
        );
      }

      const built = build(readStoredDocument(board.document));
      const revision = board.version + 1;

      const updated = await tx.board.updateMany({
        where: { id: boardId, version: board.version },
        data: {
          document: built.document as unknown as Prisma.InputJsonValue,
          version: revision,
        },
      });
      if (updated.count !== 1) {
        throw new Error('Board revision changed during commit');
      }

      const event = await tx.boardEvent.create({
        data: {
          boardId,
          eventId,
          revision,
          userId,
          type,
          payload: built.payload,
        },
      });

      return { operation: toAccepted(event), duplicate: false };
    });
  }
}
