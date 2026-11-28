import { IsEmail, IsIn, IsOptional, MaxLength } from 'class-validator';
import { BoardRole } from '../../generated/prisma/client.js';

export const ASSIGNABLE_ROLES = [BoardRole.EDITOR, BoardRole.VIEWER] as const;

export class AddBoardMemberDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsOptional()
  @IsIn(ASSIGNABLE_ROLES)
  role?: BoardRole;
}
