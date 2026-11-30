
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BoardEventCleanupService } from '../board-event-cleanup.service.js';

async function main() {
    const app = await NestFactory.createApplicationContext(AppModule);

    try {
        const prisma = app.get(PrismaService);
        const cleanup = app.get(BoardEventCleanupService);

        const board = await prisma.board.findFirst({
            orderBy: { version: 'desc' },
        });

        if (!board) {
            throw new Error('No board found. Create a test board first.');
        }

        const beforeCount = await prisma.boardEvent.count({
            where: { boardId: board.id },
        });

        const beforeBoard = await prisma.board.findUniqueOrThrow({
            where: { id: board.id },
            select: { version: true, document: true },
        });

        console.log('Before cleanup:', {
            boardId: board.id,
            eventCount: beforeCount,
            version: beforeBoard.version,
        });

        const deleted = await cleanup.deleteOldEvents();

        const afterCount = await prisma.boardEvent.count({
            where: { boardId: board.id },
        });

        const afterBoard = await prisma.board.findUniqueOrThrow({
            where: { id: board.id },
            select: { version: true, document: true },
        });

        console.log('After cleanup:', {
            deleted,
            eventCount: afterCount,
            version: afterBoard.version,
            documentUnchanged:
                JSON.stringify(beforeBoard.document) ===
                JSON.stringify(afterBoard.document),
            versionUnchanged:
                beforeBoard.version === afterBoard.version,
        });
    } finally {
        await app.close();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
