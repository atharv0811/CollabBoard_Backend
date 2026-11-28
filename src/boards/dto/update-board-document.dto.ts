import { IsInt, IsObject, IsOptional, Min } from 'class-validator';
import { Prisma } from '../../generated/prisma/client.js';

export class UpdateBoardDocumentDto {
  @IsObject()
  document: Prisma.InputJsonValue;

  @IsOptional()
  @IsInt()
  @Min(0)
  baseRevision?: number;
}
