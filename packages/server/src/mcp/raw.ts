import { randomBytes } from 'node:crypto';
import { z } from 'zod';

/**
 * draw_raw input: a small, forgiving shape description. The server fills in every field Excalidraw
 * needs, so an agent never has to know Excalidraw's element format.
 */
export const RawElementInput = z
  .object({
    type: z.enum(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line']),
    x: z.number(),
    y: z.number(),
    width: z.number().positive().optional().describe('Default 160 (shapes) or the line length.'),
    height: z.number().positive().optional().describe('Default 80 (shapes).'),
    text: z
      .string()
      .max(2000)
      .optional()
      .describe('For type "text": the text. For shapes: a label drawn inside.'),
    points: z
      .array(z.tuple([z.number(), z.number()]))
      .min(2)
      .optional()
      .describe('For arrow/line: points relative to x,y. Default [[0,0],[width,0]].'),
    strokeColor: z.string().optional().describe('Hex color, default "#1e1e1e".'),
    backgroundColor: z.string().optional().describe('Hex color or "transparent" (default).'),
    fontSize: z.number().positive().optional(),
    id: z.string().optional().describe('Optional id; generated when missing.'),
  })
  .describe('A shape for the free-drawing layer.');

export type RawElementInput = z.infer<typeof RawElementInput>;

const rnd = () => randomBytes(4).readUInt32LE() & 0x7fffffff;
const newId = () => `raw-${randomBytes(6).toString('hex')}`;

function base(
  type: string,
  x: number,
  y: number,
  w: number,
  h: number,
  input: RawElementInput,
  id = input.id ?? newId(),
) {
  return {
    id,
    type,
    x,
    y,
    width: w,
    height: h,
    angle: 0,
    strokeColor: input.strokeColor ?? '#1e1e1e',
    backgroundColor: input.backgroundColor ?? 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [] as string[],
    frameId: null,
    index: null,
    roundness: type === 'rectangle' ? { type: 3 } : type === 'arrow' || type === 'line' ? { type: 2 } : null,
    seed: rnd(),
    version: 1,
    versionNonce: rnd(),
    isDeleted: false,
    boundElements: null as Array<{ id: string; type: string }> | null,
    updated: Date.now(),
    link: null,
    locked: false,
  };
}

function text(
  id: string,
  x: number,
  y: number,
  value: string,
  fontSize: number,
  input: RawElementInput,
  containerId: string | null,
) {
  const lines = value.split('\n');
  const width = Math.max(...lines.map((l) => l.length)) * fontSize * 0.55;
  const height = lines.length * fontSize * 1.25;
  return {
    ...base('text', x, y, width, height, input, id),
    backgroundColor: 'transparent',
    text: value,
    originalText: value,
    fontSize,
    fontFamily: 5,
    textAlign: containerId ? 'center' : 'left',
    verticalAlign: containerId ? 'middle' : 'top',
    containerId,
    autoResize: true,
    lineHeight: 1.25,
  };
}

/** Full Excalidraw elements for one input (a labelled shape becomes shape + bound text). */
export function toExcalidraw(input: RawElementInput): Array<Record<string, unknown>> {
  const fontSize = input.fontSize ?? 20;
  if (input.type === 'text')
    return [text(input.id ?? newId(), input.x, input.y, input.text ?? '', fontSize, input, null)];
  if (input.type === 'arrow' || input.type === 'line') {
    const points = input.points ?? [
      [0, 0],
      [input.width ?? 160, input.height ?? 0],
    ];
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return [
      {
        ...base(
          input.type,
          input.x,
          input.y,
          Math.max(...xs) - Math.min(...xs),
          Math.max(...ys) - Math.min(...ys),
          input,
        ),
        points,
        lastCommittedPoint: null,
        startBinding: null,
        endBinding: null,
        startArrowhead: null,
        endArrowhead: input.type === 'arrow' ? 'arrow' : null,
        elbowed: false,
      },
    ];
  }
  const shape = base(input.type, input.x, input.y, input.width ?? 160, input.height ?? 80, input);
  if (!input.text) return [shape];
  const label = text(`${shape.id}-label`, 0, 0, input.text, fontSize, input, shape.id);
  label.x = shape.x + (shape.width - label.width) / 2;
  label.y = shape.y + (shape.height - label.height) / 2;
  shape.boundElements = [{ id: label.id, type: 'text' }];
  return [shape, label];
}
