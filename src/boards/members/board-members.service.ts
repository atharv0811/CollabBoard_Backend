import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Prisma, BoardRole } from '../../generated/prisma/client.js';
import { BoardAccessService } from '../access/board-access.service.js';
import { BoardMembershipEvents } from '../access/board-membership-events.js';

export interface BoardCollaborator {
  userId: string;
  name: string;
  email?: string;
  avatarUrl: string | null;
  role: 'OWNER' | BoardRole;
}

type UserSummary = {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
};

@Injectable()
export class BoardMembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BoardAccessService,
    private readonly events: BoardMembershipEvents,
  ) {}

  private toCollaborator(
    user: UserSummary,
    role: BoardCollaborator['role'],
    includeEmail: boolean,
  ): BoardCollaborator {
    return {
      userId: user.id,
      name: user.name,
      ...(includeEmail ? { email: user.email } : {}),
      avatarUrl: user.avatarUrl,
      role,
    };
  }

  async list(actorId: string, boardId: string) {
    const actorRole = await this.access.requirePermission(
      actorId,
      boardId,
      'board.view',
    );

    const board = await this.prisma.board.findUnique({
      where: { id: boardId },
      select: {
        owner: {
          select: { id: true, name: true, email: true, avatarUrl: true },
        },
        members: {
          orderBy: { createdAt: 'asc' },
          select: {
            role: true,
            user: {
              select: { id: true, name: true, email: true, avatarUrl: true },
            },
          },
        },
      },
    });

    if (!board) throw new NotFoundException('Board not found');

    const includeEmail = actorRole === 'OWNER';

    return {
      members: [
        this.toCollaborator(board.owner, 'OWNER', includeEmail),
        ...board.members.map((member) =>
          this.toCollaborator(member.user, member.role, includeEmail),
        ),
      ],
    };
  }

  async add(
    actorId: string,
    boardId: string,
    email: string,
    role: BoardRole = BoardRole.EDITOR,
  ) {
    await this.access.requirePermission(actorId, boardId, 'members.manage');

    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      select: { id: true, name: true, email: true, avatarUrl: true },
    });

    if (!user) {
      throw new NotFoundException('No registered user has that email address');
    }

    const board = await this.prisma.board.findUnique({
      where: { id: boardId },
      select: { ownerId: true },
    });

    if (!board) throw new NotFoundException('Board not found');

    if (board.ownerId === user.id) {
      throw new BadRequestException(
        'The board owner is already part of this board',
      );
    }

    try {
      await this.prisma.boardMember.create({
        data: { boardId, userId: user.id, role },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('This user is already a collaborator');
      }
      throw error;
    }

    this.events.publish({
      kind: 'role-changed',
      boardId,
      userId: user.id,
      role,
    });

    return this.toCollaborator(user, role, true);
  }

  async updateRole(
    actorId: string,
    boardId: string,
    userId: string,
    role: BoardRole,
  ) {
    await this.access.requirePermission(actorId, boardId, 'members.manage');

    const result = await this.prisma.boardMember.updateMany({
      where: { boardId, userId },
      data: { role },
    });

    if (result.count === 0) {
      throw new NotFoundException('Collaborator not found');
    }

    this.events.publish({ kind: 'role-changed', boardId, userId, role });

    return { userId, role };
  }

  async remove(actorId: string, boardId: string, userId: string) {
    await this.access.requirePermission(actorId, boardId, 'members.manage');

    const result = await this.prisma.boardMember.deleteMany({
      where: { boardId, userId },
    });

    if (result.count === 0) {
      throw new NotFoundException('Collaborator not found');
    }

    this.events.publish({ kind: 'revoked', boardId, userId });

    return { message: 'Collaborator removed successfully' };
  }
}
