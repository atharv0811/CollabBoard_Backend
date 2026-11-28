import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { OperationError } from '../collaboration/operation.errors.js';

export type RealtimeErrorCode =
  | 'INVALID_PAYLOAD'
  | 'NOT_JOINED'
  | 'BOARD_NOT_FOUND'
  | 'FORBIDDEN'
  | 'UNAUTHORIZED'
  | 'INTERNAL'
  | OperationError['code'];

export class RealtimeError extends Error {
  constructor(
    readonly code: RealtimeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RealtimeError';
  }
}

export interface AckFailure {
  ok: false;
  code: RealtimeErrorCode;
  message: string;
}

export function toAckFailure(error: unknown): AckFailure {
  if (error instanceof RealtimeError || error instanceof OperationError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof NotFoundException) {
    return { ok: false, code: 'BOARD_NOT_FOUND', message: 'Board not found' };
  }
  if (error instanceof ForbiddenException) {
    return { ok: false, code: 'FORBIDDEN', message: error.message };
  }
  if (error instanceof UnauthorizedException) {
    return { ok: false, code: 'UNAUTHORIZED', message: 'Unauthorized' };
  }
  return { ok: false, code: 'INTERNAL', message: 'Something went wrong' };
}
