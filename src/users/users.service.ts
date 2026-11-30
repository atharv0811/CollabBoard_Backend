import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

export type CreateUserData = {
  name: string;
  email: string;
  passwordHash: string;
};

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) { }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
      omit: {
        passwordHash: true,
      },
    });
  }

  async findById(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      omit: {
        passwordHash: true,
      },
    });
  }

  // Internal use only (authentication). Returns passwordHash - never send this to clients.
  async findByEmailWithPasswordHash(email: string) {
    return this.prisma.user.findUnique({
      where: { email },
    });
  }

  async createUser(data: CreateUserData) {
    try {
      const user = await this.prisma.user.create({
        data: {
          name: data.name,
          email: data.email,
          passwordHash: data.passwordHash,
        },
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      return user;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('User already exists');
      }

      throw error;
    }
  }

  async findByGoogleIdentity(providerUserId: string) {
    return this.prisma.authIdentity.findUnique({
      where: {
        provider_providerUserId: {
          provider: 'GOOGLE',
          providerUserId,
        },
      },
      select: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            avatarUrl: true,
            emailVerifiedAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });
  }

  async createGoogleUser(data: {
    name: string;
    email: string;
    providerUserId: string;
    avatarUrl?: string;
  }) {
    try {
      return await this.prisma.user.create({
        data: {
          name: data.name,
          email: data.email,
          avatarUrl: data.avatarUrl,
          emailVerifiedAt: new Date(),
          authIdentities: {
            create: {
              provider: 'GOOGLE',
              providerUserId: data.providerUserId,
            },
          },
        },
        select: {
          id: true,
          name: true,
          email: true,
          avatarUrl: true,
          emailVerifiedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'An account with this email or Google identity already exists',
        );
      }

      throw error;
    }
  }
}
