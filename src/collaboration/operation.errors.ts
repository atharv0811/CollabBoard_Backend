export type OperationErrorCode =
  | 'INVALID_PAYLOAD'
  | 'INVALID_OPERATION'
  | 'ELEMENT_EXISTS'
  | 'ELEMENT_NOT_FOUND'
  | 'BOARD_LIMIT_EXCEEDED'
  | 'DUPLICATE_EVENT_ID'
  | 'BASE_REVISION_MISMATCH';

export class OperationError extends Error {
  constructor(
    readonly code: OperationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}
