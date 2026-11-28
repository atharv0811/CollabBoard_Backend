import {
  BadRequestException,
  ConflictException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { OperationError } from './operation.errors.js';

export function toHttpException(error: unknown): unknown {
  if (!(error instanceof OperationError)) return error;
  if (
    error.code === 'BASE_REVISION_MISMATCH' ||
    error.code === 'DUPLICATE_EVENT_ID'
  ) {
    return new ConflictException(error.message);
  }
  if (error.code === 'BOARD_LIMIT_EXCEEDED') {
    return new PayloadTooLargeException(error.message);
  }
  return new BadRequestException(error.message);
}
