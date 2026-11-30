
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BoardEventCleanupService } from './board-event-cleanup.service.js';

@Module({
    imports: [PrismaModule],
    providers: [BoardEventCleanupService],
})
export class CleanupModule { }
