import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UploadsService } from './uploads.service.js';
import { R2Service } from './r2.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BoardAccessService } from '../boards/access/board-access.service.js';

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn().mockResolvedValue('https://signed.example/download'),
}));

const uuid = (char: string) =>
  `${char.repeat(8)}-${char.repeat(4)}-4${char.repeat(3)}-8${char.repeat(3)}-${char.repeat(12)}`;

describe('UploadsService', () => {
  let service: UploadsService;
  let send: ReturnType<typeof vi.fn>;
  let prisma: { board: { findUnique: ReturnType<typeof vi.fn> } };
  let access: { requirePermission: ReturnType<typeof vi.fn> };

  const boardId = uuid('1');
  const uploaderId = uuid('a');
  const viewerId = uuid('b');
  const objectKey = `${uploaderId}/${uuid('c')}.png`;

  beforeEach(async () => {
    send = vi.fn().mockResolvedValue({});
    prisma = { board: { findUnique: vi.fn() } };
    access = { requirePermission: vi.fn().mockResolvedValue('VIEWER') };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UploadsService,
        {
          provide: R2Service,
          useValue: {
            getClient: () => ({ send }),
            getBucketName: () => 'bucket',
          },
        },
        { provide: PrismaService, useValue: prisma },
        { provide: BoardAccessService, useValue: access },
      ],
    }).compile();

    service = module.get<UploadsService>(UploadsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generatePresignedDownloadUrl', () => {
    it('keeps the owner-prefix rule when no board is given', async () => {
      await expect(
        service.generatePresignedDownloadUrl(viewerId, objectKey),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.generatePresignedDownloadUrl(uploaderId, objectKey),
      ).resolves.toMatchObject({
        downloadUrl: 'https://signed.example/download',
      });
    });

    it('lets a collaborator download an image another user uploaded when the board references it', async () => {
      prisma.board.findUnique.mockResolvedValue({
        document: { elements: [{ type: 'image', objectKey }] },
      });

      await expect(
        service.generatePresignedDownloadUrl(viewerId, objectKey, boardId),
      ).resolves.toMatchObject({
        downloadUrl: 'https://signed.example/download',
      });
      expect(access.requirePermission).toHaveBeenCalledWith(
        viewerId,
        boardId,
        'board.view',
      );
    });

    it('refuses keys the board does not reference, so a board id cannot unlock arbitrary files', async () => {
      prisma.board.findUnique.mockResolvedValue({ document: { elements: [] } });

      await expect(
        service.generatePresignedDownloadUrl(viewerId, objectKey, boardId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(send).not.toHaveBeenCalled();
    });

    it('refuses users without board access', async () => {
      access.requirePermission.mockRejectedValue(new NotFoundException());

      await expect(
        service.generatePresignedDownloadUrl(viewerId, objectKey, boardId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.board.findUnique).not.toHaveBeenCalled();
    });
  });
});
