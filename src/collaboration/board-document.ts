import { OperationError } from './operation.errors.js';
import {
  parseCanvasElement,
  readElementId,
  type CanvasElement,
} from './canvas-element.validator.js';

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface BoardDocumentData {
  elements: CanvasElement[];
  viewport: Viewport;
}

export type ElementOperation =
  | { type: 'element.created'; elements: CanvasElement[] }
  | { type: 'element.updated'; elements: CanvasElement[] }
  | { type: 'element.deleted'; elementIds: string[] };

export type ElementOperationType = ElementOperation['type'];

export const DOCUMENT_REPLACED = 'document.replaced';

export const MAX_ELEMENTS_PER_OPERATION = 500;
export const MAX_ELEMENTS_PER_BOARD = 5_000;

const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function parseViewport(value: unknown): Viewport {
  if (typeof value === 'object' && value !== null) {
    const { x, y, zoom } = value as Partial<Viewport>;
    if (
      isFiniteNumber(x) &&
      isFiniteNumber(y) &&
      isFiniteNumber(zoom) &&
      zoom > 0
    ) {
      return { x, y, zoom };
    }
  }
  return DEFAULT_VIEWPORT;
}

export function readStoredDocument(json: unknown): BoardDocumentData {
  const raw =
    typeof json === 'object' && json !== null
      ? (json as { elements?: unknown; viewport?: unknown })
      : {};
  return {
    elements: Array.isArray(raw.elements)
      ? (raw.elements as CanvasElement[])
      : [],
    viewport: parseViewport(raw.viewport),
  };
}

const assertUniqueIds = (elements: CanvasElement[], label: string) => {
  if (new Set(elements.map((element) => element.id)).size !== elements.length) {
    throw new OperationError(
      'INVALID_PAYLOAD',
      `${label} contains duplicate element ids`,
    );
  }
};

export function parseFullDocument(value: unknown): BoardDocumentData {
  if (typeof value !== 'object' || value === null) {
    throw new OperationError('INVALID_PAYLOAD', 'document must be an object');
  }
  const raw = value as { elements?: unknown; viewport?: unknown };
  if (!Array.isArray(raw.elements)) {
    throw new OperationError(
      'INVALID_PAYLOAD',
      'document.elements must be an array',
    );
  }
  if (raw.elements.length > MAX_ELEMENTS_PER_BOARD) {
    throw new OperationError(
      'BOARD_LIMIT_EXCEEDED',
      'Board has too many elements',
    );
  }
  const elements = raw.elements.map(parseCanvasElement);
  assertUniqueIds(elements, 'document');
  return { elements, viewport: parseViewport(raw.viewport) };
}

const parseElementList = (value: unknown): CanvasElement[] => {
  if (!Array.isArray(value) || value.length === 0) {
    throw new OperationError(
      'INVALID_PAYLOAD',
      'elements must be a non-empty array',
    );
  }
  if (value.length > MAX_ELEMENTS_PER_OPERATION) {
    throw new OperationError(
      'INVALID_PAYLOAD',
      'too many elements in one operation',
    );
  }
  const elements = value.map(parseCanvasElement);
  assertUniqueIds(elements, 'operation');
  return elements;
};

const onlyKeys = (body: object, allowed: string) => {
  if (Object.keys(body).some((key) => key !== allowed)) {
    throw new OperationError(
      'INVALID_PAYLOAD',
      'payload has unsupported properties',
    );
  }
};

export function parseElementOperation(
  type: string,
  payload: unknown,
): ElementOperation {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new OperationError('INVALID_PAYLOAD', 'payload must be an object');
  }
  const body = payload as { elements?: unknown; elementIds?: unknown };

  if (type === 'element.created' || type === 'element.updated') {
    onlyKeys(body, 'elements');
    return { type, elements: parseElementList(body.elements) };
  }

  if (type === 'element.deleted') {
    onlyKeys(body, 'elementIds');
    const ids = body.elementIds;
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > MAX_ELEMENTS_PER_OPERATION
    ) {
      throw new OperationError(
        'INVALID_PAYLOAD',
        'elementIds must be a non-empty array',
      );
    }
    return {
      type,
      elementIds: [...new Set(ids.map((id) => readElementId(id, 'elementId')))],
    };
  }

  throw new OperationError('INVALID_OPERATION', 'unsupported operation type');
}

export function applyElementOperation(
  document: BoardDocumentData,
  operation: ElementOperation,
): BoardDocumentData {
  const current = document.elements;
  const byId = new Map(current.map((element) => [element.id, element]));

  if (operation.type === 'element.created') {
    for (const element of operation.elements) {
      if (byId.has(element.id)) {
        throw new OperationError(
          'ELEMENT_EXISTS',
          `Element ${element.id} already exists`,
        );
      }
    }
    if (current.length + operation.elements.length > MAX_ELEMENTS_PER_BOARD) {
      throw new OperationError(
        'BOARD_LIMIT_EXCEEDED',
        'Board has too many elements',
      );
    }
    return { ...document, elements: [...current, ...operation.elements] };
  }

  if (operation.type === 'element.updated') {
    const replacements = new Map<string, CanvasElement>();
    for (const element of operation.elements) {
      const existing = byId.get(element.id);
      if (!existing) {
        throw new OperationError(
          'ELEMENT_NOT_FOUND',
          `Element ${element.id} does not exist`,
        );
      }
      if (existing.type !== element.type) {
        throw new OperationError(
          'INVALID_OPERATION',
          'Element type cannot change',
        );
      }
      if (
        existing.type === 'image' &&
        element.type === 'image' &&
        existing.objectKey !== element.objectKey
      ) {
        throw new OperationError(
          'INVALID_OPERATION',
          'Image objectKey cannot change',
        );
      }
      replacements.set(element.id, element);
    }
    return {
      ...document,
      elements: current.map(
        (element) => replacements.get(element.id) ?? element,
      ),
    };
  }

  const doomed = new Set(operation.elementIds);
  return {
    ...document,
    elements: current.filter((element) => !doomed.has(element.id)),
  };
}

export function collectObjectKeys(document: BoardDocumentData): Set<string> {
  const keys = new Set<string>();
  for (const element of document.elements) {
    if (element.type === 'image' && element.objectKey)
      keys.add(element.objectKey);
  }
  return keys;
}
