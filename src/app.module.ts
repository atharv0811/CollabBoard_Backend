import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module.js';
import { UsersModule } from './users/users.module.js';
import { AuthModule } from './auth/auth.module.js';
import { SecurityModule } from './security/security.module.js';
import { BoardsModule } from './boards/boards.module.js';
import { UploadsModule } from './uploads/uploads.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { ScheduleModule } from '@nestjs/schedule';
import { CleanupModule } from './cleanup/cleanup.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    PrismaModule,
    UsersModule,
    AuthModule,
    SecurityModule,
    BoardsModule,
    UploadsModule,
    RealtimeModule,
    ScheduleModule.forRoot(),
    CleanupModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule { }
