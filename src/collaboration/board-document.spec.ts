import {
  applyElementOperation,
  parseElementOperation,
  parseFullDocument,
  readStoredDocument,
  MAX_ELEMENTS_PER_BOARD,
  type BoardDocumentData,
} from './board-document.js';
import { parseCanvasElement } from './canvas-element.validator.js';
import { OperationError } from './operation.errors.js';

const style = { strokeWidth: 2, fill: 'transparent' };
const rect = (id: string, x = 0) => ({
  id,
  type: 'rectangle',
  style,
  x,
  y: 0,
  width: 10,
  height: 10,
});
const imageKey = `${'a'.repeat(8)}-aaaa-4aaa-8aaa-${'a'.repeat(12)}/${'b'.repeat(8)}-bbbb-4bbb-8bbb-${'b'.repeat(12)}.png`;

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
  return null;
};

const emptyDoc = (): BoardDocumentData => ({
  elements: [],
  viewport: { x: 0, y: 0, zoom: 1 },
});

describe('parseCanvasElement', () => {
  it('accepts every supported element type', () => {
    const samples = [
      rect('r1'),
      { ...rect('d1'), type: 'diamond' },
      { id: 'e1', type: 'ellipse', style, cx: 1, cy: 2, rx: 3, ry: 4 },
      {
        id: 'l1',
        type: 'line',
        style,
        start: { x: 0, y: 0 },
        end: { x: 1, y: 1 },
        startBinding: { elementId: 'r1', anchor: { x: 0.5, y: 0.5 } },
      },
      {
        id: 'a1',
        type: 'arrow',
        style,
        start: { x: 0, y: 0 },
        end: { x: 5, y: 5 },
      },
      {
        id: 'f1',
        type: 'freehand',
        style,
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
      },
      { ...rect('t1'), type: 'text', text: 'hello', fontSize: 16 },
      { ...rect('i1'), type: 'image', objectKey: imageKey },
    ];

    for (const sample of samples) {
      expect(parseCanvasElement(sample)).toEqual(sample);
    }
  });

  it('rejects unknown types, extra properties and wrong shapes', () => {
    expect(
      codeOf(() => parseCanvasElement({ ...rect('x'), type: 'star' })),
    ).toBe('INVALID_PAYLOAD');
    expect(codeOf(() => parseCanvasElement({ ...rect('x'), extra: 1 }))).toBe(
      'INVALID_PAYLOAD',
    );
    expect(
      codeOf(() => parseCanvasElement({ ...rect('x'), width: 'wide' })),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() => parseCanvasElement({ ...rect('x'), x: Number.NaN })),
    ).toBe('INVALID_PAYLOAD');
    expect(codeOf(() => parseCanvasElement({ ...rect('x'), x: 1e12 }))).toBe(
      'INVALID_PAYLOAD',
    );
    expect(codeOf(() => parseCanvasElement({ ...rect('x'), width: -1 }))).toBe(
      'INVALID_PAYLOAD',
    );
    expect(
      codeOf(() =>
        parseCanvasElement({ ...rect('x'), style: { strokeWidth: 2 } }),
      ),
    ).toBe('INVALID_PAYLOAD');
    expect(codeOf(() => parseCanvasElement(null))).toBe('INVALID_PAYLOAD');
    expect(codeOf(() => parseCanvasElement([]))).toBe('INVALID_PAYLOAD');
    expect(codeOf(() => parseCanvasElement({ ...rect('bad id!') }))).toBe(
      'INVALID_PAYLOAD',
    );
  });

  it('rejects images without a confirmed upload key', () => {
    const image = { ...rect('i'), type: 'image' };
    expect(codeOf(() => parseCanvasElement({ ...image, objectKey: '' }))).toBe(
      'INVALID_PAYLOAD',
    );
    expect(
      codeOf(() =>
        parseCanvasElement({ ...image, objectKey: '../secret.png' }),
      ),
    ).toBe('INVALID_PAYLOAD');
  });
});

describe('parseElementOperation', () => {
  it('parses create, update and delete payloads', () => {
    expect(
      parseElementOperation('element.created', { elements: [rect('a')] }),
    ).toMatchObject({
      type: 'element.created',
    });
    expect(
      parseElementOperation('element.updated', { elements: [rect('a')] }),
    ).toMatchObject({
      type: 'element.updated',
    });
    expect(
      parseElementOperation('element.deleted', { elementIds: ['a', 'a', 'b'] }),
    ).toEqual({
      type: 'element.deleted',
      elementIds: ['a', 'b'],
    });
  });

  it('rejects unsupported types, arbitrary patches and malformed payloads', () => {
    expect(
      codeOf(() => parseElementOperation('board.patch', { elements: [] })),
    ).toBe('INVALID_OPERATION');
    expect(
      codeOf(() => parseElementOperation('element.updated', { name: 'x' })),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() =>
        parseElementOperation('element.updated', {
          elements: [rect('a')],
          viewport: {},
        }),
      ),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() => parseElementOperation('element.created', { elements: [] })),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() =>
        parseElementOperation('element.created', {
          elements: [rect('a'), rect('a')],
        }),
      ),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() =>
        parseElementOperation('element.deleted', { elementIds: [] }),
      ),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() =>
        parseElementOperation('element.deleted', { elementIds: [1] }),
      ),
    ).toBe('INVALID_PAYLOAD');
    expect(codeOf(() => parseElementOperation('element.created', 'nope'))).toBe(
      'INVALID_PAYLOAD',
    );
  });
});

describe('applyElementOperation', () => {
  const withElements = (...ids: string[]): BoardDocumentData => ({
    ...emptyDoc(),
    elements: ids.map((id) => parseCanvasElement(rect(id))),
  });

  it('creates elements and refuses ids that already exist', () => {
    const created = applyElementOperation(
      emptyDoc(),
      parseElementOperation('element.created', { elements: [rect('a')] }),
    );
    expect(created.elements.map((element) => element.id)).toEqual(['a']);

    expect(
      codeOf(() =>
        applyElementOperation(
          created,
          parseElementOperation('element.created', { elements: [rect('a')] }),
        ),
      ),
    ).toBe('ELEMENT_EXISTS');
  });

  it('updates whole elements and refuses missing ones', () => {
    const updated = applyElementOperation(
      withElements('a', 'b'),
      parseElementOperation('element.updated', { elements: [rect('b', 99)] }),
    );
    expect(updated.elements).toMatchObject([
      { id: 'a', x: 0 },
      { id: 'b', x: 99 },
    ]);

    expect(
      codeOf(() =>
        applyElementOperation(
          withElements('a'),
          parseElementOperation('element.updated', {
            elements: [rect('ghost')],
          }),
        ),
      ),
    ).toBe('ELEMENT_NOT_FOUND');
  });

  it('is all-or-nothing: one bad element rejects the whole batch', () => {
    const before = withElements('a');
    expect(
      codeOf(() =>
        applyElementOperation(
          before,
          parseElementOperation('element.updated', {
            elements: [rect('a', 5), rect('ghost')],
          }),
        ),
      ),
    ).toBe('ELEMENT_NOT_FOUND');
    expect(before.elements).toMatchObject([{ id: 'a', x: 0 }]);
  });

  it('does not allow an element to change type or an image to change its key', () => {
    expect(
      codeOf(() =>
        applyElementOperation(
          withElements('a'),
          parseElementOperation('element.updated', {
            elements: [
              { id: 'a', type: 'ellipse', style, cx: 0, cy: 0, rx: 1, ry: 1 },
            ],
          }),
        ),
      ),
    ).toBe('INVALID_OPERATION');

    const image = { ...rect('i'), type: 'image', objectKey: imageKey };
    const doc = applyElementOperation(
      emptyDoc(),
      parseElementOperation('element.created', { elements: [image] }),
    );
    const otherKey = imageKey.replace(/b/g, 'c');
    expect(
      codeOf(() =>
        applyElementOperation(
          doc,
          parseElementOperation('element.updated', {
            elements: [{ ...image, objectKey: otherKey }],
          }),
        ),
      ),
    ).toBe('INVALID_OPERATION');
  });

  it('deletes elements and ignores ids that are already gone (idempotent delete)', () => {
    const after = applyElementOperation(
      withElements('a', 'b'),
      parseElementOperation('element.deleted', { elementIds: ['a', 'ghost'] }),
    );
    expect(after.elements.map((element) => element.id)).toEqual(['b']);
  });

  it('never touches the viewport', () => {
    const doc: BoardDocumentData = {
      ...withElements('a'),
      viewport: { x: 5, y: 6, zoom: 2 },
    };
    const after = applyElementOperation(
      doc,
      parseElementOperation('element.updated', { elements: [rect('a', 3)] }),
    );
    expect(after.viewport).toEqual({ x: 5, y: 6, zoom: 2 });
  });

  it('enforces the per-board element limit', () => {
    const full: BoardDocumentData = {
      ...emptyDoc(),
      elements: Array.from({ length: MAX_ELEMENTS_PER_BOARD }, (_, index) =>
        parseCanvasElement(rect(`e${index}`)),
      ),
    };
    expect(
      codeOf(() =>
        applyElementOperation(
          full,
          parseElementOperation('element.created', {
            elements: [rect('extra')],
          }),
        ),
      ),
    ).toBe('BOARD_LIMIT_EXCEEDED');
  });
});

describe('documents', () => {
  it('reads legacy or malformed stored documents without throwing', () => {
    expect(readStoredDocument({ shapes: [] })).toEqual(emptyDoc());
    expect(readStoredDocument(null)).toEqual(emptyDoc());
    expect(
      readStoredDocument({
        elements: [rect('a')],
        viewport: { x: 1, y: 2, zoom: 3 },
      }).viewport,
    ).toEqual({
      x: 1,
      y: 2,
      zoom: 3,
    });
  });

  it('validates replacement documents strictly', () => {
    expect(
      parseFullDocument({
        elements: [rect('a')],
        viewport: { x: 0, y: 0, zoom: 1 },
      }).elements,
    ).toHaveLength(1);
    expect(codeOf(() => parseFullDocument({ shapes: [] }))).toBe(
      'INVALID_PAYLOAD',
    );
    expect(
      codeOf(() => parseFullDocument({ elements: [rect('a'), rect('a')] })),
    ).toBe('INVALID_PAYLOAD');
    expect(
      codeOf(() => parseFullDocument({ elements: [{ type: 'rectangle' }] })),
    ).toBe('INVALID_PAYLOAD');
  });
});
