import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  roleCan,
  type BoardAccessRole,
  type BoardPermission,
} from './board-access.types.js';

@Injectable()
export class BoardAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async getRole(
    userId: string,
    boardId: string,
  ): Promise<BoardAccessRole | null> {
    const board = await this.prisma.board.findUnique({
      where: { id: boardId },
      select: {
        ownerId: true,
        members: { where: { userId }, select: { role: true }, take: 1 },
      },
    });

    if (!board) return null;
    if (board.ownerId === userId) return 'OWNER';
    return board.members[0]?.role ?? null;
  }

  async requirePermission(
    userId: string,
    boardId: string,
    permission: BoardPermission,
  ): Promise<BoardAccessRole> {
    const role = await this.getRole(userId, boardId);

    if (!role) {
      throw new NotFoundException('Board not found');
    }

    if (!roleCan(role, permission)) {
      throw new ForbiddenException('You do not have permission to do that');
    }

    return role;
  }
}
