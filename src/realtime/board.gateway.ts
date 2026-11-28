import { Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import type { Subscription } from 'rxjs';
import { BoardAccessService } from '../boards/access/board-access.service.js';
import {
  BoardMembershipEvents,
  type MembershipChange,
} from '../boards/access/board-membership-events.js';
import {
  BoardOperationsService,
  type AcceptedOperation,
} from '../collaboration/board-operations.service.js';
import {
  SocketAuthService,
  type AuthenticatedSocketUser,
} from '../security/socket-auth.service.js';
import {
  BoardRefDto,
  CursorMovedDto,
  ElementOperationDto,
  JoinBoardDto,
  SelectionChangedDto,
  SyncBoardDto,
} from './dto/realtime.dto.js';
import { parseDto } from './parse-dto.js';
import { PresenceService } from './presence.service.js';
import {
  RealtimeError,
  toAckFailure,
  type AckFailure,
} from './realtime.errors.js';

export interface SocketData {
  user: AuthenticatedSocketUser;
  boardId?: string;
  lastCursorAt?: number;
}

type AnyEvents = Record<string, (...args: never[]) => void>;

export type BoardSocket = Socket<
  AnyEvents,
  Record<string, (...args: unknown[]) => void>,
  AnyEvents,
  SocketData
>;

type Ack<T> = ({ ok: true } & T) | AckFailure;

export const boardRoom = (boardId: string) => `board:${boardId}`;

export const toWireOperation = (operation: AcceptedOperation) => {
  const payload =
    typeof operation.payload === 'object' &&
    operation.payload !== null &&
    !Array.isArray(operation.payload)
      ? operation.payload
      : {};
  return {
    ...payload,
    type: operation.type,
    boardId: operation.boardId,
    eventId: operation.eventId,
    revision: operation.revision,
    userId: operation.userId,
    createdAt: operation.createdAt,
  };
};

const CURSOR_MIN_INTERVAL_MS = 25;

@WebSocketGateway({
  cors: { origin: 'http://localhost:5173' },
  maxHttpBufferSize: 5_000_000,
})
export class BoardGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleDestroy
{
  @WebSocketServer() server: Server;

  private readonly logger = new Logger(BoardGateway.name);
  private readonly subscriptions: Subscription[] = [];

  constructor(
    private readonly auth: SocketAuthService,
    private readonly access: BoardAccessService,
    private readonly operations: BoardOperationsService,
    private readonly presence: PresenceService,
    private readonly membershipEvents: BoardMembershipEvents,
  ) {}

  afterInit(server: Server) {
    server.use((socket, next) => {
      const token: unknown = (
        socket.handshake.auth as { token?: unknown } | undefined
      )?.token;
      this.auth.authenticate(token).then(
        (user) => {
          socket.data.user = user;
          next();
        },
        () => next(new Error('UNAUTHORIZED')),
      );
    });

    this.subscriptions.push(
      this.operations.accepted.subscribe((operation) => {
        this.server
          .to(boardRoom(operation.boardId))
          .emit(operation.type, toWireOperation(operation));
      }),
      this.membershipEvents.changes.subscribe((change) =>
        this.handleMembershipChange(change),
      ),
    );
  }

  onModuleDestroy() {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
  }

  handleConnection(socket: BoardSocket) {
    this.logger.debug(`Socket ${socket.id} connected`);
  }

  handleDisconnect(socket: BoardSocket) {
    this.leaveBoard(socket);
  }

  @SubscribeMessage('board.join')
  handleJoin(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.run(async () => {
      const dto = await parseDto(JoinBoardDto, body);
      const user = socket.data.user;

      const role = await this.access.getRole(user.id, dto.boardId);
      if (!role) throw new RealtimeError('BOARD_NOT_FOUND', 'Board not found');

      if (socket.data.boardId && socket.data.boardId !== dto.boardId) {
        this.leaveBoard(socket);
      }

      await socket.join(boardRoom(dto.boardId));
      socket.data.boardId = dto.boardId;

      let sync;
      try {
        sync = await this.operations.syncFrom(dto.boardId, dto.lastRevision);
      } catch (error) {
        this.leaveBoard(socket);
        throw error;
      }

      if (socket.disconnected) {
        socket.data.boardId = undefined;
        throw new RealtimeError(
          'NOT_JOINED',
          'Connection closed before joining finished',
        );
      }

      const { presence, firstForUser } = this.presence.join(
        dto.boardId,
        socket.id,
        user,
      );
      if (firstForUser)
        socket.to(boardRoom(dto.boardId)).emit('user.joined', presence);

      return {
        role,
        self: presence,
        sync,
        presence: this.presence.list(dto.boardId),
      };
    });
  }

  @SubscribeMessage('board.leave')
  handleLeave(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.run(async () => {
      const dto = await parseDto(BoardRefDto, body);
      if (socket.data.boardId === dto.boardId) this.leaveBoard(socket);
      return {};
    });
  }

  @SubscribeMessage('board.sync')
  handleSync(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.run(async () => {
      const dto = await parseDto(SyncBoardDto, body);
      const role = await this.requireJoined(socket, dto.boardId);
      const sync = await this.operations.syncFrom(
        dto.boardId,
        dto.afterRevision,
      );
      return { role, sync };
    });
  }

  @SubscribeMessage('element.created')
  handleCreated(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.submit(socket, 'element.created', body);
  }

  @SubscribeMessage('element.updated')
  handleUpdated(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.submit(socket, 'element.updated', body);
  }

  @SubscribeMessage('element.deleted')
  handleDeleted(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.submit(socket, 'element.deleted', body);
  }

  @SubscribeMessage('cursor.moved')
  handleCursor(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.run(async () => {
      const now = Date.now();
      if (now - (socket.data.lastCursorAt ?? 0) < CURSOR_MIN_INTERVAL_MS)
        return {};
      socket.data.lastCursorAt = now;

      const dto = await parseDto(CursorMovedDto, body);
      this.requireJoinedRoom(socket, dto.boardId);
      socket
        .to(boardRoom(dto.boardId))
        .volatile.emit('cursor.moved', {
          userId: socket.data.user.id,
          x: dto.x,
          y: dto.y,
        });
      return {};
    });
  }

  @SubscribeMessage('selection.changed')
  handleSelection(
    @ConnectedSocket() socket: BoardSocket,
    @MessageBody() body: unknown,
  ) {
    return this.run(async () => {
      const dto = await parseDto(SelectionChangedDto, body);
      this.requireJoinedRoom(socket, dto.boardId);
      socket.to(boardRoom(dto.boardId)).emit('selection.changed', {
        userId: socket.data.user.id,
        elementIds: [...new Set(dto.elementIds)],
      });
      return {};
    });
  }

  private submit(
    socket: BoardSocket,
    type: 'element.created' | 'element.updated' | 'element.deleted',
    body: unknown,
  ) {
    return this.run(async () => {
      const dto = await parseDto(ElementOperationDto, body);
      this.requireJoinedRoom(socket, dto.boardId);

      const payload =
        type === 'element.deleted'
          ? { elementIds: dto.elementIds }
          : { elements: dto.elements };

      const { operation, duplicate } = await this.operations.submit(
        socket.data.user.id,
        dto.boardId,
        dto.eventId,
        type,
        payload,
      );

      return {
        revision: operation.revision,
        eventId: operation.eventId,
        duplicate,
      };
    });
  }

  private requireJoinedRoom(socket: BoardSocket, boardId: string) {
    if (socket.data.boardId !== boardId) {
      throw new RealtimeError(
        'NOT_JOINED',
        'Join the board before sending events',
      );
    }
  }

  private async requireJoined(socket: BoardSocket, boardId: string) {
    this.requireJoinedRoom(socket, boardId);
    const role = await this.access.getRole(socket.data.user.id, boardId);
    if (!role) {
      this.revoke(socket, boardId);
      throw new RealtimeError('BOARD_NOT_FOUND', 'Board not found');
    }
    return role;
  }

  private async run<T extends object>(work: () => Promise<T>): Promise<Ack<T>> {
    try {
      return { ok: true, ...(await work()) };
    } catch (error) {
      const failure = toAckFailure(error);
      if (failure.code === 'INTERNAL') {
        this.logger.error(
          error instanceof Error ? error.message : 'Unknown realtime error',
        );
      }
      return failure;
    }
  }

  private leaveBoard(socket: BoardSocket) {
    const boardId = socket.data.boardId;
    if (!boardId) return;
    socket.data.boardId = undefined;
    void socket.leave(boardRoom(boardId));
    const left = this.presence.leave(boardId, socket.id);
    if (left?.lastForUser) {
      this.server
        .to(boardRoom(boardId))
        .emit('user.left', { userId: left.presence.userId });
    }
  }

  private revoke(socket: BoardSocket, boardId: string) {
    socket.emit('board.access.revoked', { boardId });
    this.leaveBoard(socket);
  }

  private socketsFor(boardId: string, userId?: string): BoardSocket[] {
    return this.presence
      .socketIdsOf(boardId, userId)
      .map(
        (id) => this.server.sockets.sockets.get(id) as BoardSocket | undefined,
      )
      .filter((socket): socket is BoardSocket => socket !== undefined);
  }

  private handleMembershipChange(change: MembershipChange) {
    if (change.kind === 'board-deleted') {
      for (const socket of this.socketsFor(change.boardId))
        this.revoke(socket, change.boardId);
      return;
    }
    for (const socket of this.socketsFor(change.boardId, change.userId)) {
      if (change.kind === 'revoked') this.revoke(socket, change.boardId);
      else
        socket.emit('member.role.changed', {
          boardId: change.boardId,
          role: change.role,
        });
    }
  }
}
