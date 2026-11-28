import { BoardRole } from '../../generated/prisma/client.js';

export type BoardAccessRole = 'OWNER' | BoardRole;

export type BoardPermission =
  | 'board.view'
  | 'elements.edit'
  | 'board.rename'
  | 'board.delete'
  | 'members.manage';

export const ROLE_PERMISSIONS: Record<
  BoardAccessRole,
  ReadonlySet<BoardPermission>
> = {
  OWNER: new Set<BoardPermission>([
    'board.view',
    'elements.edit',
    'board.rename',
    'board.delete',
    'members.manage',
  ]),
  EDITOR: new Set<BoardPermission>(['board.view', 'elements.edit']),
  VIEWER: new Set<BoardPermission>(['board.view']),
};

export const roleCan = (role: BoardAccessRole, permission: BoardPermission) =>
  ROLE_PERMISSIONS[role].has(permission);
