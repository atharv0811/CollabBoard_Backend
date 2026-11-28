import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BoardAccessModule } from '../boards/access/board-access.module.js';
import { BoardOperationsService } from './board-operations.service.js';

@Module({
  imports: [PrismaModule, BoardAccessModule],
  providers: [BoardOperationsService],
  exports: [BoardOperationsService],
})
export class CollaborationModule {}
