
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';

const EVENTS_TO_KEEP = 10;

@Injectable()
export class BoardEventCleanupService {
    private readonly logger = new Logger(BoardEventCleanupService.name);

    constructor(private readonly prisma: PrismaService) { }

    @Cron('0 0 0 * * *', {
        timeZone: 'Asia/Kolkata',
    })
    async cleanupOldEvents(): Promise<void> {
        this.logger.log('Starting BoardEvent cleanup');

        try {
            const deletedCount = await this.deleteOldEvents();

            this.logger.log(
                `BoardEvent cleanup completed. Deleted ${deletedCount} old events.`,
            );
        } catch (error) {
            this.logger.error('BoardEvent cleanup failed', error);
        }
    }

    async deleteOldEvents(): Promise<number> {
        return this.prisma.$executeRaw`
    DELETE FROM "BoardEvent" AS event
    USING (
      SELECT
        "boardId",
        "eventId",
        ROW_NUMBER() OVER (
          PARTITION BY "boardId"
          ORDER BY "revision" DESC
        ) AS row_number
      FROM "BoardEvent"
    ) AS ranked
    WHERE event."boardId" = ranked."boardId"
      AND event."eventId" = ranked."eventId"
      AND ranked.row_number >  ${EVENTS_TO_KEEP}
  `;
    }

}
