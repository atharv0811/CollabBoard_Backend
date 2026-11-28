import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service.js';

export interface AuthenticatedSocketUser {
  id: string;
  name: string;
  avatarUrl: string | null;
}

@Injectable()
export class SocketAuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async authenticate(token: unknown): Promise<AuthenticatedSocketUser> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new UnauthorizedException('Missing token');
    }

    let userId: unknown;
    try {
      const payload = await this.jwtService.verifyAsync<{ sub?: unknown }>(
        token,
      );
      userId = payload.sub;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }

    if (typeof userId !== 'string') {
      throw new UnauthorizedException('Invalid token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, avatarUrl: true },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid token');
    }

    return user;
  }
}
