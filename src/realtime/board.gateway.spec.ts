import { Subject } from 'rxjs';
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { BoardGateway, boardRoom, type BoardSocket } from './board.gateway.js';
import { PresenceService } from './presence.service.js';
import type { SocketAuthService } from '../security/socket-auth.service.js';
import type { BoardAccessService } from '../boards/access/board-access.service.js';
import {
  BoardMembershipEvents,
  type MembershipChange,
} from '../boards/access/board-membership-events.js';
import type {
  AcceptedOperation,
  BoardOperationsService,
} from '../collaboration/board-operations.service.js';
import { OperationError } from '../collaboration/operation.errors.js';

const boardId = '11111111-1111-4111-8111-111111111111';
const otherBoardId = '99999999-9999-4999-8999-999999999999';
const eventId = '44444444-4444-4444-8444-444444444444';
const alice = { id: 'alice', name: 'Alice', avatarUrl: null };
const bob = { id: 'bob', name: 'Bob', avatarUrl: null };

const style = { strokeWidth: 2, fill: 'transparent' };
const rect = (id: string) => ({
  id,
  type: 'rectangle',
  style,
  x: 0,
  y: 0,
  width: 1,
  height: 1,
});

function createSocket(id: string, user: typeof alice) {
  const roomEmit = vi.fn();
  const volatileEmit = vi.fn();
  return {
    id,
    data: { user } as BoardSocket['data'],
    join: vi.fn().mockResolvedValue(undefined),
    leave: vi.fn().mockResolvedValue(undefined),
    emit: vi.fn(),
    roomEmit,
    volatileEmit,
    to: vi
      .fn()
      .mockReturnValue({ emit: roomEmit, volatile: { emit: volatileEmit } }),
  };
}

type FakeSocket = ReturnType<typeof createSocket>;

describe('BoardGateway', () => {
  let gateway: BoardGateway;
  let auth: { authenticate: ReturnType<typeof vi.fn> };
  let access: { getRole: ReturnType<typeof vi.fn> };
  let operations: {
    accepted: Subject<AcceptedOperation>;
    submit: ReturnType<typeof vi.fn>;
    syncFrom: ReturnType<typeof vi.fn>;
  };
  let membership: BoardMembershipEvents;
  let presence: PresenceService;
  let serverEmit: ReturnType<typeof vi.fn>;
  let serverTo: ReturnType<typeof vi.fn>;
  let liveSockets: Map<string, FakeSocket>;
  let middleware: (socket: unknown, next: (error?: Error) => void) => void;

  const asSocket = (socket: FakeSocket) => socket as unknown as BoardSocket;

  beforeEach(() => {
    auth = { authenticate: vi.fn() };
    access = { getRole: vi.fn().mockResolvedValue('EDITOR') };
    operations = {
      accepted: new Subject<AcceptedOperation>(),
      submit: vi.fn(),
      syncFrom: vi
        .fn()
        .mockResolvedValue({
          type: 'snapshot',
          revision: 3,
          document: { elements: [] },
        }),
    };
    membership = new BoardMembershipEvents();
    presence = new PresenceService();
    serverEmit = vi.fn();
    serverTo = vi.fn().mockReturnValue({ emit: serverEmit });
    liveSockets = new Map();

    gateway = new BoardGateway(
      auth as unknown as SocketAuthService,
      access as unknown as BoardAccessService,
      operations as unknown as BoardOperationsService,
      presence,
      membership,
    );
    gateway.server = {
      to: serverTo,
      sockets: { sockets: liveSockets },
      use: vi.fn((fn: typeof middleware) => {
        middleware = fn;
      }),
    } as unknown as BoardGateway['server'];
    gateway.afterInit(gateway.server);
  });

  afterEach(() => gateway.onModuleDestroy());

  const connect = (id: string, user = alice) => {
    const socket = createSocket(id, user);
    liveSockets.set(id, socket);
    return socket;
  };

  describe('authentication', () => {
    const handshake = (token?: unknown) => ({
      handshake: { auth: { token } },
      data: {} as Record<string, unknown>,
    });

    it('accepts a valid JWT and stores the verified user on the socket', async () => {
      auth.authenticate.mockResolvedValue(alice);
      const socket = handshake('good-token');
      const next = vi.fn();

      middleware(socket, next);
      await vi.waitFor(() => expect(next).toHaveBeenCalled());

      expect(auth.authenticate).toHaveBeenCalledWith('good-token');
      expect(next).toHaveBeenCalledWith();
      expect(socket.data.user).toEqual(alice);
    });

    it('rejects invalid or missing tokens with a generic error', async () => {
      auth.authenticate.mockRejectedValue(
        new UnauthorizedException('Invalid token'),
      );
      const next = vi.fn();

      middleware(handshake('bad'), next);
      await vi.waitFor(() => expect(next).toHaveBeenCalled());

      const error = next.mock.calls[0]?.[0] as unknown;
      expect(error).toBeInstanceOf(Error);
      expect(error).toHaveProperty('message', 'UNAUTHORIZED');
    });
  });

  describe('board.join', () => {
    it('refuses to join boards the user cannot access, without saying whether the board exists', async () => {
      access.getRole.mockResolvedValue(null);
      const socket = connect('s1');

      const ack = await gateway.handleJoin(asSocket(socket), { boardId });

      expect(ack).toEqual({
        ok: false,
        code: 'BOARD_NOT_FOUND',
        message: 'Board not found',
      });
      expect(socket.join).not.toHaveBeenCalled();
      expect(operations.syncFrom).not.toHaveBeenCalled();
    });

    it('validates the payload', async () => {
      const socket = connect('s1');

      await expect(
        gateway.handleJoin(asSocket(socket), { boardId: 'nope' }),
      ).resolves.toMatchObject({
        ok: false,
        code: 'INVALID_PAYLOAD',
      });
      await expect(
        gateway.handleJoin(asSocket(socket), null),
      ).resolves.toMatchObject({
        ok: false,
        code: 'INVALID_PAYLOAD',
      });
      await expect(
        gateway.handleJoin(asSocket(socket), { boardId, lastRevision: -1 }),
      ).resolves.toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
      await expect(
        gateway.handleJoin(asSocket(socket), { boardId, role: 'OWNER' }),
      ).resolves.toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    });

    it('joins the room, returns role, sync data and presence, and announces the user', async () => {
      const bobSocket = connect('s-bob', bob);
      await gateway.handleJoin(asSocket(bobSocket), { boardId });
      const aliceSocket = connect('s-alice');

      const ack = await gateway.handleJoin(asSocket(aliceSocket), {
        boardId,
        lastRevision: 2,
      });

      expect(operations.syncFrom).toHaveBeenLastCalledWith(boardId, 2);
      expect(aliceSocket.join).toHaveBeenCalledWith(boardRoom(boardId));
      expect(ack).toMatchObject({
        ok: true,
        role: 'EDITOR',
        sync: { type: 'snapshot', revision: 3 },
        self: { userId: 'alice', name: 'Alice' },
      });
      expect(
        (ack as { presence: { userId: string }[] }).presence
          .map((user) => user.userId)
          .sort(),
      ).toEqual(['alice', 'bob']);
      expect(aliceSocket.roomEmit).toHaveBeenCalledWith(
        'user.joined',
        expect.objectContaining({ userId: 'alice' }),
      );
    });

    it('trusts the verified identity, never a user id from the payload', async () => {
      const socket = connect('s1');

      await gateway.handleJoin(asSocket(socket), { boardId });

      expect(access.getRole).toHaveBeenCalledWith('alice', boardId);
    });

    it('does not announce a second tab of the same user', async () => {
      const first = connect('tab-1');
      await gateway.handleJoin(asSocket(first), { boardId });
      const second = connect('tab-2');

      const ack = (await gateway.handleJoin(asSocket(second), { boardId })) as {
        presence: unknown[];
      };

      expect(second.roomEmit).not.toHaveBeenCalled();
      expect(ack.presence).toHaveLength(1);
    });

    it('leaves the previous board when joining another', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });

      await gateway.handleJoin(asSocket(socket), { boardId: otherBoardId });

      expect(socket.leave).toHaveBeenCalledWith(boardRoom(boardId));
      expect(socket.data.boardId).toBe(otherBoardId);
      expect(presence.list(boardId)).toEqual([]);
    });

    it('does not register presence for a socket that disconnected while joining', async () => {
      const socket = connect('s1') as FakeSocket & { disconnected: boolean };
      socket.disconnected = false;
      operations.syncFrom.mockImplementation(() => {
        socket.disconnected = true;
        return Promise.resolve({
          type: 'snapshot',
          revision: 0,
          document: { elements: [] },
        });
      });

      await expect(
        gateway.handleJoin(asSocket(socket), { boardId }),
      ).resolves.toMatchObject({
        ok: false,
        code: 'NOT_JOINED',
      });
      expect(presence.list(boardId)).toEqual([]);
      expect(socket.data.boardId).toBeUndefined();
    });

    it('leaves the room again if the initial sync fails', async () => {
      operations.syncFrom.mockRejectedValue(new Error('db down'));
      const socket = connect('s1');

      await expect(
        gateway.handleJoin(asSocket(socket), { boardId }),
      ).resolves.toMatchObject({
        ok: false,
        code: 'INTERNAL',
      });
      expect(socket.leave).toHaveBeenCalledWith(boardRoom(boardId));
      expect(presence.list(boardId)).toEqual([]);
    });
  });

  describe('persistent operations', () => {
    const joined = async (user = alice, id = 's1') => {
      const socket = connect(id, user);
      await gateway.handleJoin(asSocket(socket), { boardId });
      return socket;
    };

    it('submits element.created with the verified user and acknowledges with the revision', async () => {
      const socket = await joined();
      operations.submit.mockResolvedValue({
        duplicate: false,
        operation: { revision: 9, eventId },
      });

      const ack = await gateway.handleCreated(asSocket(socket), {
        boardId,
        eventId,
        elements: [rect('a')],
      });

      expect(operations.submit).toHaveBeenCalledWith(
        'alice',
        boardId,
        eventId,
        'element.created',
        {
          elements: [rect('a')],
        },
      );
      expect(ack).toEqual({ ok: true, revision: 9, eventId, duplicate: false });
    });

    it('routes updates and deletes with the right payload shape', async () => {
      const socket = await joined();
      operations.submit.mockResolvedValue({
        duplicate: true,
        operation: { revision: 2, eventId },
      });

      const updated = await gateway.handleUpdated(asSocket(socket), {
        boardId,
        eventId,
        elements: [rect('a')],
      });
      expect(operations.submit).toHaveBeenLastCalledWith(
        'alice',
        boardId,
        eventId,
        'element.updated',
        {
          elements: [rect('a')],
        },
      );
      expect(updated).toMatchObject({ ok: true, duplicate: true });

      await gateway.handleDeleted(asSocket(socket), {
        boardId,
        eventId,
        elementIds: ['a'],
      });
      expect(operations.submit).toHaveBeenLastCalledWith(
        'alice',
        boardId,
        eventId,
        'element.deleted',
        {
          elementIds: ['a'],
        },
      );
    });

    it('reports viewer attempts as FORBIDDEN', async () => {
      const socket = await joined();
      operations.submit.mockRejectedValue(new ForbiddenException('nope'));

      await expect(
        gateway.handleCreated(asSocket(socket), {
          boardId,
          eventId,
          elements: [rect('a')],
        }),
      ).resolves.toMatchObject({ ok: false, code: 'FORBIDDEN' });
    });

    it('surfaces operation errors with their codes', async () => {
      const socket = await joined();
      operations.submit.mockRejectedValue(
        new OperationError('ELEMENT_NOT_FOUND', 'missing'),
      );

      await expect(
        gateway.handleUpdated(asSocket(socket), {
          boardId,
          eventId,
          elements: [rect('a')],
        }),
      ).resolves.toEqual({
        ok: false,
        code: 'ELEMENT_NOT_FOUND',
        message: 'missing',
      });
    });

    it('rejects operations for a board the socket has not joined', async () => {
      const socket = await joined();

      await expect(
        gateway.handleCreated(asSocket(socket), {
          boardId: otherBoardId,
          eventId,
          elements: [rect('a')],
        }),
      ).resolves.toMatchObject({ ok: false, code: 'NOT_JOINED' });
      expect(operations.submit).not.toHaveBeenCalled();
    });

    it('rejects sockets that never joined', async () => {
      const socket = connect('lurker');

      await expect(
        gateway.handleDeleted(asSocket(socket), {
          boardId,
          eventId,
          elementIds: ['a'],
        }),
      ).resolves.toMatchObject({ ok: false, code: 'NOT_JOINED' });
    });

    it('rejects malformed envelopes and client-supplied identity fields', async () => {
      const socket = await joined();

      await expect(
        gateway.handleCreated(asSocket(socket), {
          boardId,
          eventId: 'not-a-uuid',
          elements: [],
        }),
      ).resolves.toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
      await expect(
        gateway.handleCreated(asSocket(socket), {
          boardId,
          eventId,
          elements: [rect('a')],
          userId: 'bob',
          revision: 1,
        }),
      ).resolves.toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
      expect(operations.submit).not.toHaveBeenCalled();
    });

    it('broadcasts accepted operations to the board room only', () => {
      operations.accepted.next({
        boardId,
        eventId,
        revision: 4,
        userId: 'alice',
        type: 'element.created',
        payload: { elements: [rect('a')] },
        createdAt: 1,
      });

      expect(serverTo).toHaveBeenCalledWith(boardRoom(boardId));
      expect(serverEmit).toHaveBeenCalledWith('element.created', {
        elements: [rect('a')],
        type: 'element.created',
        boardId,
        eventId,
        revision: 4,
        userId: 'alice',
        createdAt: 1,
      });
    });
  });

  describe('board.sync', () => {
    it('returns missing events for a joined socket', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });
      operations.syncFrom.mockResolvedValue({
        type: 'events',
        revision: 5,
        events: [],
      });

      await expect(
        gateway.handleSync(asSocket(socket), { boardId, afterRevision: 5 }),
      ).resolves.toMatchObject({
        ok: true,
        role: 'EDITOR',
        sync: { type: 'events', revision: 5 },
      });
      expect(operations.syncFrom).toHaveBeenLastCalledWith(boardId, 5);
    });

    it('evicts a socket whose access was removed', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });
      access.getRole.mockResolvedValue(null);

      await expect(
        gateway.handleSync(asSocket(socket), { boardId }),
      ).resolves.toMatchObject({
        ok: false,
        code: 'BOARD_NOT_FOUND',
      });
      expect(socket.emit).toHaveBeenCalledWith('board.access.revoked', {
        boardId,
      });
      expect(socket.leave).toHaveBeenCalled();
    });

    it('requires a prior join', async () => {
      const socket = connect('s1');

      await expect(
        gateway.handleSync(asSocket(socket), { boardId }),
      ).resolves.toMatchObject({
        ok: false,
        code: 'NOT_JOINED',
      });
    });
  });

  describe('ephemeral events', () => {
    it('relays cursor positions to other clients with the server-derived user id', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });

      await gateway.handleCursor(asSocket(socket), { boardId, x: 10, y: 20 });

      expect(socket.volatileEmit).toHaveBeenCalledWith('cursor.moved', {
        userId: 'alice',
        x: 10,
        y: 20,
      });
    });

    it('drops cursor events sent faster than the rate limit', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });

      await gateway.handleCursor(asSocket(socket), { boardId, x: 1, y: 1 });
      await gateway.handleCursor(asSocket(socket), { boardId, x: 2, y: 2 });

      expect(socket.volatileEmit).toHaveBeenCalledTimes(1);
    });

    it('rejects non-finite coordinates and unjoined boards', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });

      await expect(
        gateway.handleSelection(asSocket(socket), {
          boardId: otherBoardId,
          elementIds: [],
        }),
      ).resolves.toMatchObject({ ok: false, code: 'NOT_JOINED' });

      socket.data.lastCursorAt = 0;
      await expect(
        gateway.handleCursor(asSocket(socket), { boardId, x: 'left', y: 0 }),
      ).resolves.toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    });

    it('relays de-duplicated selections', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });

      await gateway.handleSelection(asSocket(socket), {
        boardId,
        elementIds: ['a', 'a', 'b'],
      });

      expect(socket.roomEmit).toHaveBeenCalledWith('selection.changed', {
        userId: 'alice',
        elementIds: ['a', 'b'],
      });
    });

    it('never persists presence data', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });
      await gateway.handleCursor(asSocket(socket), { boardId, x: 1, y: 1 });
      await gateway.handleSelection(asSocket(socket), {
        boardId,
        elementIds: ['a'],
      });

      expect(operations.submit).not.toHaveBeenCalled();
    });
  });

  describe('leaving and disconnecting', () => {
    it('announces user.left only when the last tab of a user leaves', async () => {
      const tabOne = connect('tab-1');
      const tabTwo = connect('tab-2');
      await gateway.handleJoin(asSocket(tabOne), { boardId });
      await gateway.handleJoin(asSocket(tabTwo), { boardId });

      gateway.handleDisconnect(asSocket(tabOne));
      expect(serverEmit).not.toHaveBeenCalledWith(
        'user.left',
        expect.anything(),
      );

      gateway.handleDisconnect(asSocket(tabTwo));
      expect(serverEmit).toHaveBeenCalledWith('user.left', { userId: 'alice' });
      expect(presence.list(boardId)).toEqual([]);
    });

    it('supports an explicit board.leave', async () => {
      const socket = connect('s1');
      await gateway.handleJoin(asSocket(socket), { boardId });

      await expect(
        gateway.handleLeave(asSocket(socket), { boardId }),
      ).resolves.toEqual({ ok: true });
      expect(socket.leave).toHaveBeenCalledWith(boardRoom(boardId));
      expect(socket.data.boardId).toBeUndefined();
    });
  });

  describe('membership changes', () => {
    const publish = (change: MembershipChange) => membership.publish(change);

    it('evicts only the removed collaborator', async () => {
      const aliceSocket = connect('s-alice');
      const bobSocket = connect('s-bob', bob);
      await gateway.handleJoin(asSocket(aliceSocket), { boardId });
      await gateway.handleJoin(asSocket(bobSocket), { boardId });

      publish({ kind: 'revoked', boardId, userId: 'bob' });

      expect(bobSocket.emit).toHaveBeenCalledWith('board.access.revoked', {
        boardId,
      });
      expect(bobSocket.leave).toHaveBeenCalled();
      expect(aliceSocket.emit).not.toHaveBeenCalledWith(
        'board.access.revoked',
        expect.anything(),
      );
    });

    it('tells a collaborator when their role changes', async () => {
      const bobSocket = connect('s-bob', bob);
      await gateway.handleJoin(asSocket(bobSocket), { boardId });

      publish({ kind: 'role-changed', boardId, userId: 'bob', role: 'VIEWER' });

      expect(bobSocket.emit).toHaveBeenCalledWith('member.role.changed', {
        boardId,
        role: 'VIEWER',
      });
    });

    it('evicts everyone when the board is deleted', async () => {
      const aliceSocket = connect('s-alice');
      const bobSocket = connect('s-bob', bob);
      await gateway.handleJoin(asSocket(aliceSocket), { boardId });
      await gateway.handleJoin(asSocket(bobSocket), { boardId });

      publish({ kind: 'board-deleted', boardId });

      expect(aliceSocket.emit).toHaveBeenCalledWith('board.access.revoked', {
        boardId,
      });
      expect(bobSocket.emit).toHaveBeenCalledWith('board.access.revoked', {
        boardId,
      });
    });
  });

  it('translates unexpected failures into a generic INTERNAL ack that leaks no details', async () => {
    operations.syncFrom.mockRejectedValue(new Error('password=hunter2'));
    const socket = connect('s1');

    const ack = await gateway.handleJoin(asSocket(socket), { boardId });

    expect(ack).toEqual({
      ok: false,
      code: 'INTERNAL',
      message: 'Something went wrong',
    });
  });

  it('maps a Nest NotFoundException to BOARD_NOT_FOUND', async () => {
    const socket = connect('s1');
    await gateway.handleJoin(asSocket(socket), { boardId });
    operations.submit.mockRejectedValue(new NotFoundException());

    await expect(
      gateway.handleDeleted(asSocket(socket), {
        boardId,
        eventId,
        elementIds: ['a'],
      }),
    ).resolves.toMatchObject({ ok: false, code: 'BOARD_NOT_FOUND' });
  });
});
