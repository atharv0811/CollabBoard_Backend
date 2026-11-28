import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import type { BoardRole } from '../../generated/prisma/client.js';

export type MembershipChange =
  | { kind: 'role-changed'; boardId: string; userId: string; role: BoardRole }
  | { kind: 'revoked'; boardId: string; userId: string }
  | { kind: 'board-deleted'; boardId: string };

@Injectable()
export class BoardMembershipEvents {
  readonly changes = new Subject<MembershipChange>();

  publish(change: MembershipChange) {
    this.changes.next(change);
  }
}
