import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto.js';
import { BoardAccessService } from './access/board-access.service.js';
import { BoardMembershipEvents } from './access/board-membership-events.js';
import { BoardOperationsService } from '../collaboration/board-operations.service.js';
import { toHttpException } from '../collaboration/operation-http.js';

type CreateBoardData = {
  name: string;
  document: Prisma.InputJsonValue;
};

@Injectable()
export class BoardsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BoardAccessService,
    private readonly operations: BoardOperationsService,
    private readonly membershipEvents: BoardMembershipEvents,
  ) {}

  private normalizeName(name: string): string {
    return name.trim().replace(/\s+/g, ' ');
  }

  private serializeBoard<
    T extends {
      createdAt: Date;
      updatedAt: Date;
    },
  >(board: T) {
    return {
      ...board,
      createdAt: board.createdAt.getTime(),
      updatedAt: board.updatedAt.getTime(),
    };
  }

  async createBoard(ownerId: string, data: CreateBoardData) {
    const name = this.normalizeName(data.name);

    if (!name || name.length > 80) {
      throw new BadRequestException('Invalid board name');
    }

    const existing = await this.prisma.board.findFirst({
      where: {
        ownerId,
        name: {
          equals: name,
          mode: 'insensitive',
        },
      },
    });

    if (existing) {
      throw new ConflictException('A board with this name already exists');
    }

    const board = await this.prisma.board.create({
      data: {
        name,
        document: data.document,
        ownerId,
      },
    });

    return this.serializeBoard(board);
  }

  async listBoards(userId: string, pagination: PaginationQueryDto) {
    const { page, limit } = pagination;

    const skip = (page - 1) * limit;
    const where = {
      OR: [{ ownerId: userId }, { members: { some: { userId } } }],
    };

    const [boards, total] = await Promise.all([
      this.prisma.board.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          name: true,
          ownerId: true,
          createdAt: true,
          updatedAt: true,
          members: {
            where: { userId },
            select: { role: true },
            take: 1,
          },
        },
      }),
      this.prisma.board.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      boards: boards.map(({ members, ...board }) =>
        this.serializeBoard({
          ...board,
          role: board.ownerId === userId ? 'OWNER' : members[0]?.role,
        }),
      ),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1 && total > 0,
      },
    };
  }

  async getBoard(userId: string, id: string) {
    const role = await this.access.requirePermission(userId, id, 'board.view');

    const board = await this.prisma.board.findUnique({
      where: { id },
    });

    if (!board) {
      throw new NotFoundException('Board not found');
    }

    return { ...this.serializeBoard(board), role };
  }

  async deleteBoard(userId: string, id: string) {
    await this.access.requirePermission(userId, id, 'board.delete');

    const result = await this.prisma.board.deleteMany({
      where: { id, ownerId: userId },
    });

    if (result.count === 0) {
      throw new NotFoundException('Board not found');
    }

    this.membershipEvents.publish({ kind: 'board-deleted', boardId: id });

    return {
      message: 'Board deleted successfully',
    };
  }

  async renameBoard(ownerId: string, id: string, newName: string) {
    await this.access.requirePermission(ownerId, id, 'board.rename');

    const name = this.normalizeName(newName);

    if (!name || name.length > 80) {
      throw new BadRequestException('Invalid board name');
    }

    const board = await this.prisma.board.findFirst({
      where: { id, ownerId },
    });

    if (!board) {
      throw new NotFoundException('Board not found');
    }

    const duplicate = await this.prisma.board.findFirst({
      where: {
        ownerId,
        id: { not: id },
        name: {
          equals: name,
          mode: 'insensitive',
        },
      },
    });

    if (duplicate) {
      throw new ConflictException('A board with this name already exists');
    }

    const result = await this.prisma.board.updateMany({
      where: {
        id,
        ownerId,
      },
      data: { name },
    });

    if (result.count === 0) {
      throw new NotFoundException('Board not found');
    }

    return this.getBoard(ownerId, id);
  }

  async updateDocument(
    userId: string,
    id: string,
    document: Prisma.InputJsonValue,
    baseRevision?: number,
  ) {
    try {
      await this.operations.replaceDocument(userId, id, document, baseRevision);
    } catch (error) {
      throw toHttpException(error);
    }

    return this.getBoard(userId, id);
  }
}
