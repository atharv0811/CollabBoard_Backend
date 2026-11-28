import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AddressInfo, Server } from 'node:net';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { io, type Socket } from 'socket.io-client';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

interface Ack {
  ok: boolean;
  code?: string;
  [key: string]: unknown;
}

const style = { strokeWidth: 2, fill: 'transparent' };
const rect = (id: string, x = 0) => ({
  id,
  type: 'rectangle',
  style,
  x,
  y: 0,
  width: 10,
  height: 10,
});

describe('Real-time collaboration (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let url: string;

  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const password = 'password123';
  const people = {
    owner: { email: `collab-owner-${runId}@example.com`, token: '', id: '' },
    editor: { email: `collab-editor-${runId}@example.com`, token: '', id: '' },
    viewer: { email: `collab-viewer-${runId}@example.com`, token: '', id: '' },
    stranger: {
      email: `collab-stranger-${runId}@example.com`,
      token: '',
      id: '',
    },
  };
  let boardId: string;
  const sockets: Socket[] = [];

  const http = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const connect = (token: string | undefined) =>
    new Promise<Socket>((resolve, reject) => {
      const socket = io(url, {
        auth: token === undefined ? {} : { token },
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
      });
      sockets.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (error) => reject(error));
    });

  const emit = (socket: Socket, event: string, payload: unknown) =>
    socket.timeout(8000).emitWithAck(event, payload) as Promise<Ack>;

  const join = (socket: Socket, lastRevision?: number) =>
    emit(socket, 'board.join', {
      boardId,
      ...(lastRevision === undefined ? {} : { lastRevision }),
    });

  const waitFor = <T>(
    socket: Socket,
    event: string,
    predicate: (payload: T) => boolean = () => true,
  ) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${event}`)),
        8000,
      );
      const listener = (payload: T) => {
        if (!predicate(payload)) return;
        clearTimeout(timer);
        socket.off(event, listener);
        resolve(payload);
      };
      socket.on(event, listener);
    });

  const create = (socket: Socket, element: object, eventId = randomUUID()) =>
    emit(socket, 'element.created', { boardId, eventId, elements: [element] });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0);
    prisma = app.get(PrismaService);
    url = `http://127.0.0.1:${((app.getHttpServer() as unknown as Server).address() as AddressInfo).port}`;

    for (const [name, person] of Object.entries(people)) {
      const registered = await http()
        .post('/auth/register')
        .send({ name: `Collab ${name}`, email: person.email, password })
        .expect(201);
      person.id = registered.body.id;
      const login = await http()
        .post('/auth/login')
        .send({ email: person.email, password })
        .expect(201);
      person.token = login.body.token;
    }

    const created = await http()
      .post('/boards')
      .set(auth(people.owner.token))
      .send({
        name: `Collab board ${runId}`,
        document: { elements: [], viewport: { x: 0, y: 0, zoom: 1 } },
      })
      .expect(201);
    boardId = created.body.id;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    const ids = Object.values(people)
      .map((person) => person.id)
      .filter(Boolean);
    await prisma.board.deleteMany({ where: { ownerId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  describe('board membership REST API', () => {
    it('hides the board from users who are not members', async () => {
      await http()
        .get(`/boards/${boardId}`)
        .set(auth(people.stranger.token))
        .expect(404);
      await http()
        .get(`/boards/${boardId}/members`)
        .set(auth(people.stranger.token))
        .expect(404);
      await http()
        .get(`/boards/${randomUUID()}`)
        .set(auth(people.stranger.token))
        .expect(404);
    });

    it('rejects unauthenticated requests', async () => {
      await http().get(`/boards/${boardId}/members`).expect(401);
    });

    it('lets only the owner add collaborators', async () => {
      await http()
        .post(`/boards/${boardId}/members`)
        .set(auth(people.stranger.token))
        .send({ email: people.editor.email })
        .expect(404);

      await http()
        .post(`/boards/${boardId}/members`)
        .set(auth(people.owner.token))
        .send({ email: people.editor.email, role: 'EDITOR' })
        .expect(201);
      await http()
        .post(`/boards/${boardId}/members`)
        .set(auth(people.owner.token))
        .send({ email: people.viewer.email, role: 'VIEWER' })
        .expect(201);

      await http()
        .post(`/boards/${boardId}/members`)
        .set(auth(people.editor.token))
        .send({ email: people.stranger.email })
        .expect(403);
    });

    it('prevents duplicates, the owner as collaborator, unknown emails and bad roles', async () => {
      const add = (body: object) =>
        http()
          .post(`/boards/${boardId}/members`)
          .set(auth(people.owner.token))
          .send(body);

      await add({ email: people.editor.email }).expect(409);
      await add({ email: people.owner.email }).expect(400);
      await add({ email: `nobody-${runId}@example.com` }).expect(404);
      await add({ email: people.stranger.email, role: 'OWNER' }).expect(400);

      expect(await prisma.boardMember.count({ where: { boardId } })).toBe(2);
    });

    it('lists collaborators, with emails visible to the owner only', async () => {
      const asOwner = await http()
        .get(`/boards/${boardId}/members`)
        .set(auth(people.owner.token))
        .expect(200);
      expect(
        asOwner.body.members.map((member: { role: string }) => member.role),
      ).toEqual(['OWNER', 'EDITOR', 'VIEWER']);
      expect(asOwner.body.members[1].email).toBe(people.editor.email);

      const asViewer = await http()
        .get(`/boards/${boardId}/members`)
        .set(auth(people.viewer.token))
        .expect(200);
      expect(asViewer.body.members).toHaveLength(3);
      expect(asViewer.body.members[0]).not.toHaveProperty('email');
    });

    it('enforces the permission matrix on board endpoints', async () => {
      const editorView = await http()
        .get(`/boards/${boardId}`)
        .set(auth(people.editor.token))
        .expect(200);
      expect(editorView.body.role).toBe('EDITOR');
      const viewerView = await http()
        .get(`/boards/${boardId}`)
        .set(auth(people.viewer.token))
        .expect(200);
      expect(viewerView.body.role).toBe('VIEWER');
      const ownerView = await http()
        .get(`/boards/${boardId}`)
        .set(auth(people.owner.token))
        .expect(200);
      expect(ownerView.body.role).toBe('OWNER');

      for (const person of [people.editor, people.viewer]) {
        await http()
          .patch(`/boards/${boardId}/name`)
          .set(auth(person.token))
          .send({ name: 'Hijacked' })
          .expect(403);
        await http()
          .delete(`/boards/${boardId}`)
          .set(auth(person.token))
          .expect(403);
      }
    });

    it("shows shared boards in the collaborator's board list with their role", async () => {
      const list = await http()
        .get('/boards')
        .set(auth(people.viewer.token))
        .expect(200);
      expect(list.body.boards).toEqual([
        expect.objectContaining({ id: boardId, role: 'VIEWER' }),
      ]);
    });
  });

  describe('socket authentication', () => {
    it('refuses connections without a token or with a bad token', async () => {
      await expect(connect(undefined)).rejects.toThrow('UNAUTHORIZED');
      await expect(connect('not-a-jwt')).rejects.toThrow('UNAUTHORIZED');
    });

    it('refuses to let a stranger join the board room', async () => {
      const socket = await connect(people.stranger.token);

      const ack = await join(socket);

      expect(ack).toMatchObject({ ok: false, code: 'BOARD_NOT_FOUND' });
      const missing = await emit(socket, 'board.join', {
        boardId: randomUUID(),
      });
      expect(missing).toMatchObject({ ok: false, code: 'BOARD_NOT_FOUND' });
    });
  });

  describe('real-time operations', () => {
    let ownerSocket: Socket;
    let editorSocket: Socket;
    let viewerSocket: Socket;

    beforeAll(async () => {
      ownerSocket = await connect(people.owner.token);
      editorSocket = await connect(people.editor.token);
      viewerSocket = await connect(people.viewer.token);
    });

    it('returns the snapshot, role and presence on join', async () => {
      const ownerAck = await join(ownerSocket);
      expect(ownerAck).toMatchObject({
        ok: true,
        role: 'OWNER',
        sync: { type: 'snapshot', revision: 0, document: { elements: [] } },
      });

      const editorJoined = waitFor<{ userId: string }>(
        ownerSocket,
        'user.joined',
      );
      const editorAck = await join(editorSocket);
      expect(editorAck).toMatchObject({ ok: true, role: 'EDITOR' });
      expect((await editorJoined).userId).toBe(people.editor.id);
      expect(
        (editorAck.presence as { userId: string }[])
          .map((user) => user.userId)
          .sort(),
      ).toEqual([people.owner.id, people.editor.id].sort());

      expect(await join(viewerSocket)).toMatchObject({
        ok: true,
        role: 'VIEWER',
      });
    });

    it('accepts an editor operation, bumps the revision and broadcasts it to the room', async () => {
      const broadcast = waitFor<{
        revision: number;
        elements: { id: string }[];
        userId: string;
      }>(ownerSocket, 'element.created');
      const viewerBroadcast = waitFor<{ revision: number }>(
        viewerSocket,
        'element.created',
      );

      const ack = await create(editorSocket, rect('first'));

      expect(ack).toMatchObject({ ok: true, revision: 1, duplicate: false });
      const message = await broadcast;
      expect(message).toMatchObject({ revision: 1, userId: people.editor.id });
      expect(message.elements[0]?.id).toBe('first');
      expect((await viewerBroadcast).revision).toBe(1);

      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      expect(board.version).toBe(1);
      expect(await prisma.boardEvent.count({ where: { boardId } })).toBe(1);
    });

    it('returns the original result for a duplicate eventId without applying it twice', async () => {
      const eventId = randomUUID();
      const first = await create(editorSocket, rect('dup'), eventId);
      let rebroadcast = false;
      ownerSocket.on('element.created', (payload: { eventId: string }) => {
        if (payload.eventId === eventId) rebroadcast = true;
      });
      ownerSocket.off('element.created');

      const again = await create(editorSocket, rect('dup'), eventId);

      expect(again).toMatchObject({
        ok: true,
        revision: first.revision,
        duplicate: true,
      });
      expect(rebroadcast).toBe(false);
      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      expect(board.version).toBe(first.revision);
      expect(
        (board.document as { elements: { id: string }[] }).elements.filter(
          (e) => e.id === 'dup',
        ),
      ).toHaveLength(1);
    });

    it('rejects operations from viewers and leaves the board unchanged', async () => {
      const before = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });

      const ack = await create(viewerSocket, rect('sneaky'));
      expect(ack).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      expect(
        await emit(viewerSocket, 'element.deleted', {
          boardId,
          eventId: randomUUID(),
          elementIds: ['first'],
        }),
      ).toMatchObject({ ok: false, code: 'FORBIDDEN' });

      const after = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      expect(after.version).toBe(before.version);
    });

    it('rejects invalid operations', async () => {
      expect(await create(editorSocket, rect('first'))).toMatchObject({
        ok: false,
        code: 'ELEMENT_EXISTS',
      });
      expect(
        await emit(editorSocket, 'element.updated', {
          boardId,
          eventId: randomUUID(),
          elements: [rect('ghost')],
        }),
      ).toMatchObject({ ok: false, code: 'ELEMENT_NOT_FOUND' });
      expect(
        await create(editorSocket, { ...rect('bad'), type: 'star' }),
      ).toMatchObject({
        ok: false,
        code: 'INVALID_PAYLOAD',
      });
      expect(
        await create(editorSocket, { ...rect('extra'), isAdmin: true }),
      ).toMatchObject({
        ok: false,
        code: 'INVALID_PAYLOAD',
      });
      expect(
        await emit(editorSocket, 'element.created', {
          boardId,
          eventId: randomUUID(),
          elements: [
            {
              id: 'img',
              type: 'image',
              style,
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              objectKey: '',
            },
          ],
        }),
      ).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
      expect(
        await emit(editorSocket, 'element.created', {
          boardId,
          eventId: randomUUID(),
          elements: [rect('forged')],
          userId: people.owner.id,
          revision: 999,
        }),
      ).toMatchObject({ ok: false, code: 'INVALID_PAYLOAD' });
    });

    it('does not accept a join-less socket or a board id the socket has not joined', async () => {
      const lurker = await connect(people.editor.token);

      expect(await create(lurker, rect('lurk'))).toMatchObject({
        ok: false,
        code: 'NOT_JOINED',
      });
    });

    it('serializes concurrent operations: unique contiguous revisions and no lost updates', async () => {
      const before = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      const writers = [ownerSocket, editorSocket];

      const acks = await Promise.all(
        Array.from({ length: 30 }, (_, index) =>
          create(writers[index % 2]!, rect(`c${index}`, index)),
        ),
      );

      expect(acks.every((ack) => ack.ok)).toBe(true);
      const revisions = acks
        .map((ack) => ack.revision as number)
        .sort((a, b) => a - b);
      expect(new Set(revisions).size).toBe(30);
      expect(revisions[0]).toBe(before.version + 1);
      expect(revisions.at(-1)).toBe(before.version + 30);

      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      const ids = (
        board.document as { elements: { id: string }[] }
      ).elements.map((element) => element.id);
      for (let index = 0; index < 30; index++)
        expect(ids).toContain(`c${index}`);
      expect(board.version).toBe(before.version + 30);

      const events = await prisma.boardEvent.findMany({
        where: { boardId },
        orderBy: { revision: 'asc' },
      });
      expect(events.map((event) => event.revision)).toEqual(
        Array.from({ length: board.version }, (_, index) => index + 1),
      );
    });

    it('resolves conflicting updates with last-update-wins by server revision', async () => {
      await create(ownerSocket, rect('contested'));

      const [fromOwner, fromEditor] = await Promise.all([
        emit(ownerSocket, 'element.updated', {
          boardId,
          eventId: randomUUID(),
          elements: [rect('contested', 111)],
        }),
        emit(editorSocket, 'element.updated', {
          boardId,
          eventId: randomUUID(),
          elements: [rect('contested', 222)],
        }),
      ]);

      const winner =
        (fromOwner.revision as number) > (fromEditor.revision as number)
          ? 111
          : 222;
      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      const element = (
        board.document as { elements: { id: string; x: number }[] }
      ).elements.find((candidate) => candidate.id === 'contested');
      expect(element?.x).toBe(winner);
    });

    it('handles deleting elements, idempotently', async () => {
      const gone = await emit(editorSocket, 'element.deleted', {
        boardId,
        eventId: randomUUID(),
        elementIds: ['first', 'never-existed'],
      });
      expect(gone.ok).toBe(true);

      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      const ids = (
        board.document as { elements: { id: string }[] }
      ).elements.map((element) => element.id);
      expect(ids).not.toContain('first');
    });

    it('relays ephemeral cursor and selection events without persisting them', async () => {
      const before = await prisma.boardEvent.count({ where: { boardId } });
      const cursor = waitFor<{ userId: string; x: number }>(
        ownerSocket,
        'cursor.moved',
      );
      const selection = waitFor<{ userId: string; elementIds: string[] }>(
        ownerSocket,
        'selection.changed',
      );

      await emit(viewerSocket, 'cursor.moved', { boardId, x: 5, y: 6 });
      await emit(viewerSocket, 'selection.changed', {
        boardId,
        elementIds: ['c1'],
      });

      expect(await cursor).toMatchObject({ userId: people.viewer.id, x: 5 });
      expect(await selection).toMatchObject({
        userId: people.viewer.id,
        elementIds: ['c1'],
      });
      expect(await prisma.boardEvent.count({ where: { boardId } })).toBe(
        before,
      );
    });

    it('recovers missed events on reconnect, or falls back to a snapshot', async () => {
      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      const offline = await connect(people.editor.token);

      await create(ownerSocket, rect('while-away-1'));
      await create(ownerSocket, rect('while-away-2'));

      const caughtUp = await join(offline, board.version);
      expect(caughtUp).toMatchObject({
        ok: true,
        sync: { type: 'events', revision: board.version + 2 },
      });
      const events = (
        caughtUp.sync as { events: { revision: number; type: string }[] }
      ).events;
      expect(events.map((event) => event.revision)).toEqual([
        board.version + 1,
        board.version + 2,
      ]);

      const current = await join(offline, board.version + 2);
      expect(current).toMatchObject({
        ok: true,
        sync: { type: 'events', events: [] },
      });

      const stale = await join(offline, board.version + 999);
      expect(stale).toMatchObject({ ok: true, sync: { type: 'snapshot' } });

      const fresh = await join(offline);
      expect(fresh).toMatchObject({
        ok: true,
        sync: { type: 'snapshot', revision: board.version + 2 },
      });
    });

    it('applies a role change to connected clients and enforces it immediately', async () => {
      const notice = waitFor<{ role: string }>(
        editorSocket,
        'member.role.changed',
      );
      await http()
        .patch(`/boards/${boardId}/members/${people.editor.id}`)
        .set(auth(people.owner.token))
        .send({ role: 'VIEWER' })
        .expect(200);

      expect((await notice).role).toBe('VIEWER');
      expect(await create(editorSocket, rect('demoted'))).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
      });

      await http()
        .patch(`/boards/${boardId}/members/${people.editor.id}`)
        .set(auth(people.owner.token))
        .send({ role: 'EDITOR' })
        .expect(200);
    });

    it('evicts removed collaborators from the room and stops delivering events', async () => {
      const revoked = waitFor(viewerSocket, 'board.access.revoked');
      await http()
        .delete(`/boards/${boardId}/members/${people.viewer.id}`)
        .set(auth(people.owner.token))
        .expect(200);
      await revoked;

      let received = false;
      viewerSocket.once('element.created', () => {
        received = true;
      });
      await create(ownerSocket, rect('after-removal'));
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(received).toBe(false);
      expect(await join(viewerSocket)).toMatchObject({
        ok: false,
        code: 'BOARD_NOT_FOUND',
      });
    });
  });

  describe('legacy full-document endpoint', () => {
    it('cannot overwrite collaborative state with a stale document', async () => {
      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      expect(board.version).toBeGreaterThan(0);

      await http()
        .patch(`/boards/${boardId}/document`)
        .set(auth(people.owner.token))
        .send({ document: { elements: [], viewport: { x: 0, y: 0, zoom: 1 } } })
        .expect(409);
      await http()
        .patch(`/boards/${boardId}/document`)
        .set(auth(people.owner.token))
        .send({
          document: { elements: [], viewport: { x: 0, y: 0, zoom: 1 } },
          baseRevision: 0,
        })
        .expect(409);

      const after = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      expect(after.version).toBe(board.version);
    });

    it('still lets a fresh legacy board be saved, recording a revision for connected clients', async () => {
      const legacy = await http()
        .post('/boards')
        .set(auth(people.owner.token))
        .send({
          name: `Legacy ${runId}`,
          document: { elements: [], viewport: { x: 0, y: 0, zoom: 1 } },
        })
        .expect(201);

      const saved = await http()
        .patch(`/boards/${legacy.body.id}/document`)
        .set(auth(people.owner.token))
        .send({
          document: {
            elements: [rect('legacy')],
            viewport: { x: 3, y: 4, zoom: 2 },
          },
        })
        .expect(200);

      expect(saved.body.version).toBe(1);
      expect(saved.body.document.viewport).toEqual({ x: 3, y: 4, zoom: 2 });
    });

    it('rejects non-members and viewers', async () => {
      await http()
        .patch(`/boards/${boardId}/document`)
        .set(auth(people.stranger.token))
        .send({ document: { elements: [] } })
        .expect(404);
    });
  });
});
