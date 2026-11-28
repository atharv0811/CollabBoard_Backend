import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const COORDINATE_LIMIT = 10_000_000;

export class BoardRefDto {
  @IsUUID('4')
  boardId: string;
}

export class JoinBoardDto extends BoardRefDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  lastRevision?: number;
}

export class SyncBoardDto extends BoardRefDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  afterRevision?: number;
}

export class ElementOperationDto extends BoardRefDto {
  @IsUUID('4')
  eventId: string;

  @IsOptional()
  @IsArray()
  elements?: unknown[];

  @IsOptional()
  @IsArray()
  elementIds?: unknown[];
}

export class CursorMovedDto extends BoardRefDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-COORDINATE_LIMIT)
  @Max(COORDINATE_LIMIT)
  x: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-COORDINATE_LIMIT)
  @Max(COORDINATE_LIMIT)
  y: number;
}

export class SelectionChangedDto extends BoardRefDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  elementIds: string[];
}
