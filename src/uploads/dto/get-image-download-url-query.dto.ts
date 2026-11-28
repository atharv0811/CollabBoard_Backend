import { IsOptional, IsUUID } from 'class-validator';
import { GetImageDownloadUrlDto } from './get-image-download-url.dto.js';

export class GetImageDownloadUrlQueryDto extends GetImageDownloadUrlDto {
  @IsOptional()
  @IsUUID('4')
  boardId?: string;
}
