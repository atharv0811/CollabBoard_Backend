import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { BoardAccessService } from './board-access.service.js';
import { BoardMembershipEvents } from './board-membership-events.js';

@Module({
  imports: [PrismaModule],
  providers: [BoardAccessService, BoardMembershipEvents],
  exports: [BoardAccessService, BoardMembershipEvents],
})
export class BoardAccessModule {}
