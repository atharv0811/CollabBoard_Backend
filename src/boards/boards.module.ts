import { Module } from '@nestjs/common';
import { BoardsService } from './boards.service.js';
import { BoardsController } from './boards.controller.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SecurityModule } from '../security/security.module.js';
import { BoardAccessModule } from './access/board-access.module.js';
import { CollaborationModule } from '../collaboration/collaboration.module.js';
import { BoardMembersService } from './members/board-members.service.js';
import { BoardMembersController } from './members/board-members.controller.js';

@Module({
  imports: [
    PrismaModule,
    SecurityModule,
    BoardAccessModule,
    CollaborationModule,
  ],
  providers: [BoardsService, BoardMembersService],
  controllers: [BoardsController, BoardMembersController],
  exports: [BoardsService],
})
export class BoardsModule {}
