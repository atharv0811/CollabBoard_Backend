# Real-time collaboration

Operation-based, server-authoritative sync over Socket.IO. No CRDT library. Conflicts are resolved with last-update-wins, ordered by the server's per-board revision (`Board.version`), never by client clocks.

## Roles

| Permission | OWNER | EDITOR | VIEWER |
|---|---|---|---|
| View board | yes | yes | yes |
| Create / update / delete elements | yes | yes | no |
| Rename / delete board, manage members | yes | no | no |

`Board.ownerId` is the owner. `BoardMember` rows only ever hold EDITOR or VIEWER. All checks go through `BoardAccessService` (REST controllers, the WebSocket gateway, and the image download endpoint). A user with no access gets the same 404 / `BOARD_NOT_FOUND` as for a board that does not exist.

## REST

| Route | Who |
|---|---|
| `GET /boards` | lists owned and shared boards, each with `role` |
| `GET /boards/:id` | any member; response includes `role` and `version` |
| `GET /boards/:id/members` | any member (emails visible to the owner only) |
| `POST /boards/:id/members` `{ email, role? }` | owner. 404 unknown email, 400 owner, 409 duplicate |
| `PATCH /boards/:id/members/:userId` `{ role }` | owner |
| `DELETE /boards/:id/members/:userId` | owner |
| `PATCH /boards/:id/document` `{ document, baseRevision? }` | legacy full replace; see below |
| `GET /uploads/images/download-url?objectKey&boardId` | any member, only for keys the board references |

`PATCH /boards/:id/document` is kept for legacy callers. It is validated like any other write, bumps the revision and records a `document.replaced` event. Without `baseRevision` it only succeeds while the board has never had a revision (`version === 0`); otherwise `baseRevision` must equal the current version or the request gets 409. A stale client can therefore never overwrite collaborative state.

## Socket.IO contract

Connect with `io(origin, { auth: { token: <JWT> } })`. The token is verified by middleware before the connection is accepted (`connect_error` message `UNAUTHORIZED` otherwise). It is never read from the URL. User identity always comes from the verified token.

Client to server (all acknowledged unless noted; ack is `{ ok: true, ... }` or `{ ok: false, code, message }`):

| Event | Payload | Ack |
|---|---|---|
| `board.join` | `{ boardId, lastRevision? }` | `{ role, self, presence[], sync }` |
| `board.sync` | `{ boardId, afterRevision? }` | `{ role, sync }` |
| `board.leave` | `{ boardId }` | `{}` |
| `element.created` | `{ boardId, eventId, elements[] }` | `{ revision, eventId, duplicate }` |
| `element.updated` | `{ boardId, eventId, elements[] }` | same |
| `element.deleted` | `{ boardId, eventId, elementIds[] }` | same |
| `cursor.moved` | `{ boardId, x, y }` (rate limited, not persisted) | `{}` |
| `selection.changed` | `{ boardId, elementIds[] }` (not persisted) | `{}` |

`sync` is `{ type: 'snapshot', revision, document }` or `{ type: 'events', revision, events[] }`.

Server to client:

| Event | Payload |
|---|---|
| `element.created` / `element.updated` / `element.deleted` | accepted operation: `{ type, boardId, eventId, revision, userId, createdAt, elements \| elementIds }`, sent to everyone in the room including the sender |
| `document.replaced` | `{ type, boardId, eventId, revision, userId, createdAt }`; clients must fetch a snapshot |
| `user.joined` | presence user `{ userId, name, avatarUrl, tone }` |
| `user.left` | `{ userId }` |
| `cursor.moved` | `{ userId, x, y }` |
| `selection.changed` | `{ userId, elementIds }` |
| `member.role.changed` | `{ boardId, role }` |
| `board.access.revoked` | `{ boardId }`; the socket has been removed from the room |

Error codes: `INVALID_PAYLOAD`, `INVALID_OPERATION`, `NOT_JOINED`, `BOARD_NOT_FOUND`, `FORBIDDEN`, `UNAUTHORIZED`, `ELEMENT_EXISTS`, `ELEMENT_NOT_FOUND`, `BOARD_LIMIT_EXCEEDED`, `DUPLICATE_EVENT_ID`, `BASE_REVISION_MISMATCH`, `INTERNAL`.

## Operation processing

`BoardOperationsService.submit`:

1. Permission check (`elements.edit`) against the database on every operation, so role changes apply immediately.
2. Strict validation of the payload. Elements must match a supported `CanvasElement` shape exactly (no extra properties, finite bounded numbers, bounded text and freehand length). Arbitrary patches are impossible: the only operations are whole-element create, whole-element update and delete by id.
3. Duplicate check by `(boardId, eventId)`. A duplicate returns the original result with `duplicate: true` and is not applied or broadcast again. The same `eventId` from a different user is rejected.
4. One Prisma transaction: `SELECT ... FOR UPDATE` on the board row (serialises writers per board), re-check duplicate, apply, `updateMany where version = <read version>` as a second guard, insert the `BoardEvent` with `revision = version + 1`. The unique `(boardId, revision)` and `(boardId, eventId)` constraints are the final backstop.
5. After commit, the accepted operation is published and the gateway broadcasts it to the room.

Policies:

- Create of an existing id: rejected (`ELEMENT_EXISTS`). Update of a missing id: rejected (`ELEMENT_NOT_FOUND`). Delete of a missing id: ignored (idempotent).
- A batch is all-or-nothing and consumes one revision.
- An element's `type` cannot change. An image's `objectKey` cannot change, and must look like `<uuid>/<uuid>.(png|jpg|webp)`; an empty key (upload in progress) is rejected, so unfinished uploads are never persisted or broadcast.
- Limits: 500 elements per operation, 5000 per board.

## Recovery

`board.join` with `lastRevision` returns the missing events when they are contiguous, at most 500, and contain no `document.replaced`; otherwise a full snapshot. The client buffers out-of-order events, ignores duplicates and stale revisions, and requests `board.sync` when it sees a gap.

## Client behaviour (frontend repo)

- Local edits are diffed from the Zustand store and queued in an outbox; one operation is in flight at a time and is retried with the same `eventId` after reconnects, so retries are idempotent.
- Remote operations are applied with `applyRemoteChanges`, which does not touch undo history and does not create outbound operations. If a local change to the same element is still waiting to be accepted, the remote change to that element is skipped, because the local one will be ordered after it.
- A rejected operation clears the outbox and reloads from the server.
- Viewport is per user, stored in localStorage per board; it is not shared and not part of any operation.

### Undo / redo

The existing snapshot history is kept. Every remote change is rebased into all undo and redo snapshots, so undoing restores only what the local user changed. The resulting difference is sent as ordinary operations, so an undo is a new inverse operation and never replays an old document. Limitations: if another user changed or deleted the same element afterwards, their version wins and undo is a no-op for it; an element someone else deleted cannot be resurrected by undo; a full snapshot reload (reconnect after a large gap) clears history.

### Images

Image elements are only synced once their upload is confirmed and `objectKey` is set. Collaborators render other users' images through the board-scoped download URL. In collaborative mode the client never deletes objects from storage, so an image referenced by another user's state or recoverable history is never removed; unreferenced uploads are not garbage-collected yet.

## Known limitations

- Presence is in memory, so it is per server instance. Running several instances needs the Socket.IO Redis adapter and shared presence.
- `BoardEvent` rows are never pruned.
- `BoardEvent.userId` is `ON DELETE RESTRICT`, so deleting a user who authored events on someone else's board is blocked until the board is deleted.
- Whole-element LWW: two users editing different properties of one element concurrently keep only the later one.
- Socket CORS origin is `http://localhost:5173`, like the REST CORS setting in `main.ts`.
