import { Module } from '@nestjs/common';
import { BoardAccessModule } from '../boards/access/board-access.module.js';
import { CollaborationModule } from '../collaboration/collaboration.module.js';
import { SecurityModule } from '../security/security.module.js';
import { BoardGateway } from './board.gateway.js';
import { PresenceService } from './presence.service.js';

@Module({
  imports: [BoardAccessModule, CollaborationModule, SecurityModule],
  providers: [BoardGateway, PresenceService],
})
export class RealtimeModule {}
