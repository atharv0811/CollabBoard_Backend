import { OperationError } from './operation.errors.js';

export interface Point {
  x: number;
  y: number;
}

export interface ElementStyle {
  strokeWidth: number;
  fill: string;
}

export interface Binding {
  elementId: string;
  anchor?: Point;
}

interface ElementBase {
  id: string;
  style: ElementStyle;
}

interface BoxFields {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ConnectorFields {
  start: Point;
  end: Point;
  startBinding?: Binding;
  endBinding?: Binding;
}

export type CanvasElement =
  | (ElementBase & BoxFields & { type: 'rectangle' })
  | (ElementBase & BoxFields & { type: 'diamond' })
  | (ElementBase & {
      type: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
    })
  | (ElementBase & ConnectorFields & { type: 'line' })
  | (ElementBase & ConnectorFields & { type: 'arrow' })
  | (ElementBase & { type: 'freehand'; points: Point[] })
  | (ElementBase & BoxFields & { type: 'text'; text: string; fontSize: number })
  | (ElementBase & BoxFields & { type: 'image'; objectKey: string });

export type ElementType = CanvasElement['type'];

export const MAX_COORDINATE = 10_000_000;
export const MAX_FREEHAND_POINTS = 5_000;
export const MAX_TEXT_LENGTH = 10_000;
export const MAX_ELEMENT_ID_LENGTH = 64;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const OBJECT_KEY_PATTERN = new RegExp(
  `^${UUID}/${UUID}\\.(png|jpg|webp)$`,
  'i',
);

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const invalid = (message: string): never => {
  throw new OperationError('INVALID_PAYLOAD', message);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const exactKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
) => {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key))
      invalid(`${label} has unsupported property "${key}"`);
  }
  for (const key of required) {
    if (!(key in value)) invalid(`${label} is missing "${key}"`);
  }
};

const readNumber = (
  value: unknown,
  label: string,
  min = -MAX_COORDINATE,
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return invalid(`${label} must be a finite number`);
  }
  if (value < min || value > MAX_COORDINATE) {
    return invalid(`${label} is out of range`);
  }
  return value;
};

const readString = (
  value: unknown,
  label: string,
  maxLength: number,
): string => {
  if (typeof value !== 'string') return invalid(`${label} must be a string`);
  if (value.length > maxLength) return invalid(`${label} is too long`);
  return value;
};

export const readElementId = (value: unknown, label = 'id'): string => {
  const id = readString(value, label, MAX_ELEMENT_ID_LENGTH);
  if (!id || !ID_PATTERN.test(id))
    invalid(`${label} is not a valid element id`);
  return id;
};

const readPoint = (value: unknown, label: string): Point => {
  if (!isRecord(value)) return invalid(`${label} must be a point`);
  exactKeys(value, ['x', 'y'], [], label);
  return {
    x: readNumber(value.x, `${label}.x`),
    y: readNumber(value.y, `${label}.y`),
  };
};

const readBinding = (value: unknown, label: string): Binding => {
  if (!isRecord(value)) return invalid(`${label} must be an object`);
  exactKeys(value, ['elementId'], ['anchor'], label);
  const binding: Binding = {
    elementId: readElementId(value.elementId, `${label}.elementId`),
  };
  if (value.anchor !== undefined)
    binding.anchor = readPoint(value.anchor, `${label}.anchor`);
  return binding;
};

const readStyle = (value: unknown): ElementStyle => {
  if (!isRecord(value)) return invalid('style must be an object');
  exactKeys(value, ['strokeWidth', 'fill'], [], 'style');
  const strokeWidth = readNumber(value.strokeWidth, 'style.strokeWidth', 0);
  if (strokeWidth > 100) invalid('style.strokeWidth is out of range');
  return { strokeWidth, fill: readString(value.fill, 'style.fill', 64) };
};

const BOX_KEYS = ['x', 'y', 'width', 'height'] as const;
const BASE_KEYS = ['id', 'type', 'style'] as const;
const CONNECTOR_REQUIRED = ['start', 'end'] as const;
const CONNECTOR_OPTIONAL = ['startBinding', 'endBinding'] as const;

const readBox = (value: Record<string, unknown>): BoxFields => ({
  x: readNumber(value.x, 'x'),
  y: readNumber(value.y, 'y'),
  width: readNumber(value.width, 'width', 0),
  height: readNumber(value.height, 'height', 0),
});

const readConnector = (value: Record<string, unknown>): ConnectorFields => {
  const connector: ConnectorFields = {
    start: readPoint(value.start, 'start'),
    end: readPoint(value.end, 'end'),
  };
  if (value.startBinding !== undefined) {
    connector.startBinding = readBinding(value.startBinding, 'startBinding');
  }
  if (value.endBinding !== undefined) {
    connector.endBinding = readBinding(value.endBinding, 'endBinding');
  }
  return connector;
};

export function parseCanvasElement(value: unknown): CanvasElement {
  if (!isRecord(value)) return invalid('element must be an object');

  const id = () => readElementId(value.id);
  const style = () => readStyle(value.style);

  switch (value.type) {
    case 'rectangle':
    case 'diamond': {
      exactKeys(value, [...BASE_KEYS, ...BOX_KEYS], [], value.type);
      return { id: id(), type: value.type, style: style(), ...readBox(value) };
    }
    case 'ellipse':
      exactKeys(value, [...BASE_KEYS, 'cx', 'cy', 'rx', 'ry'], [], 'ellipse');
      return {
        id: id(),
        type: 'ellipse',
        style: style(),
        cx: readNumber(value.cx, 'cx'),
        cy: readNumber(value.cy, 'cy'),
        rx: readNumber(value.rx, 'rx', 0),
        ry: readNumber(value.ry, 'ry', 0),
      };
    case 'line':
    case 'arrow': {
      exactKeys(
        value,
        [...BASE_KEYS, ...CONNECTOR_REQUIRED],
        CONNECTOR_OPTIONAL,
        value.type,
      );
      return {
        id: id(),
        type: value.type,
        style: style(),
        ...readConnector(value),
      };
    }
    case 'freehand': {
      exactKeys(value, [...BASE_KEYS, 'points'], [], 'freehand');
      if (!Array.isArray(value.points))
        return invalid('points must be an array');
      if (value.points.length > MAX_FREEHAND_POINTS) {
        return invalid('freehand element has too many points');
      }
      return {
        id: id(),
        type: 'freehand',
        style: style(),
        points: value.points.map((point, index) =>
          readPoint(point, `points[${index}]`),
        ),
      };
    }
    case 'text':
      exactKeys(
        value,
        [...BASE_KEYS, ...BOX_KEYS, 'text', 'fontSize'],
        [],
        'text',
      );
      return {
        id: id(),
        type: 'text',
        style: style(),
        ...readBox(value),
        text: readString(value.text, 'text', MAX_TEXT_LENGTH),
        fontSize: readNumber(value.fontSize, 'fontSize', 1),
      };
    case 'image': {
      exactKeys(value, [...BASE_KEYS, ...BOX_KEYS, 'objectKey'], [], 'image');
      const objectKey = readString(value.objectKey, 'objectKey', 200);
      if (!OBJECT_KEY_PATTERN.test(objectKey)) {
        return invalid('image elements require a confirmed uploaded objectKey');
      }
      return {
        id: id(),
        type: 'image',
        style: style(),
        ...readBox(value),
        objectKey,
      };
    }
    default:
      return invalid('unsupported element type');
  }
}
