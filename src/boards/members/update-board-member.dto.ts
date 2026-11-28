import { IsIn } from 'class-validator';
import { BoardRole } from '../../generated/prisma/client.js';
import { ASSIGNABLE_ROLES } from './add-board-member.dto.js';

export class UpdateBoardMemberDto {
  @IsIn(ASSIGNABLE_ROLES)
  role: BoardRole;
}
