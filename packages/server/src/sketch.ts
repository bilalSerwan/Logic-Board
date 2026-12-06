import type { FreeElement } from '@logicboard/core';

/**
 * Builds complete Excalidraw elements for seeded sketches (sample and demo boards). Phase 2 replaces
 * these hand-placed shapes with typed cards laid out by the server.
 */

type Base = Record<string, unknown> & { id: string; type: string };

const FONT_HAND = 5; // Excalifont
const FONT_CODE = 8; // Comic Shanns (Excalidraw's code font)

export class Sketch {
  private readonly elements: Base[] = [];
  private n = 0;

  constructor(private readonly prefix: string) {}

  /** A box with centered text inside (bound text, like Excalidraw does it). */
  box(
    x: number,
    y: number,
    width: number,
    height: number,
    text: string,
    opts: {
      fill?: string;
      stroke?: string;
      code?: boolean;
      fontSize?: number;
      align?: 'left' | 'center';
    } = {},
  ): string {
    const id = this.id();
    const textId = this.id();
    this.push({
      ...this.common(id, 'rectangle', x, y, width, height),
      strokeColor: opts.stroke ?? '#1e1e1e',
      backgroundColor: opts.fill ?? 'transparent',
      roundness: { type: 3 },
      boundElements: [{ type: 'text', id: textId }],
    });
    const fontSize = opts.fontSize ?? 18;
    const lines = text.split('\n');
    const textHeight = lines.length * fontSize * 1.25;
    const textWidth = Math.min(width - 16, Math.max(...lines.map((l) => l.length)) * fontSize * 0.55);
    this.push({
      ...this.common(
        textId,
        'text',
        x + (width - textWidth) / 2,
        y + (height - textHeight) / 2,
        textWidth,
        textHeight,
      ),
      strokeColor: opts.stroke ?? '#1e1e1e',
      ...this.textProps(text, fontSize, opts.code ? FONT_CODE : FONT_HAND),
      textAlign: opts.align ?? 'center',
      verticalAlign: 'middle',
      containerId: id,
    });
    return id;
  }

  text(
    x: number,
    y: number,
    text: string,
    opts: { fontSize?: number; code?: boolean; color?: string } = {},
  ): string {
    const id = this.id();
    const fontSize = opts.fontSize ?? 18;
    const lines = text.split('\n');
    this.push({
      ...this.common(
        id,
        'text',
        x,
        y,
        Math.max(...lines.map((l) => l.length)) * fontSize * 0.55,
        lines.length * fontSize * 1.25,
      ),
      strokeColor: opts.color ?? '#1e1e1e',
      ...this.textProps(text, fontSize, opts.code ? FONT_CODE : FONT_HAND),
      textAlign: 'left',
      verticalAlign: 'top',
      containerId: null,
    });
    return id;
  }

  /** An arrow between two boxes (from the right edge of `from` to the left edge of `to`), bound to both. */
  arrow(fromId: string, toId: string, opts: { color?: string; dashed?: boolean } = {}): string {
    const from = this.get(fromId);
    const to = this.get(toId);
    const sx = (from.x as number) + (from.width as number) + 6;
    const sy = (from.y as number) + (from.height as number) / 2;
    const ex = (to.x as number) - 6;
    const ey = (to.y as number) + (to.height as number) / 2;
    const id = this.id();
    this.push({
      ...this.common(id, 'arrow', sx, sy, Math.abs(ex - sx), Math.abs(ey - sy)),
      strokeColor: opts.color ?? '#1e1e1e',
      strokeStyle: opts.dashed ? 'dashed' : 'solid',
      roundness: { type: 2 },
      points: [
        [0, 0],
        [ex - sx, ey - sy],
      ],
      lastCommittedPoint: null,
      startBinding: { elementId: fromId, focus: 0, gap: 6 },
      endBinding: { elementId: toId, focus: 0, gap: 6 },
      startArrowhead: null,
      endArrowhead: 'arrow',
      elbowed: false,
    });
    for (const target of [from, to]) {
      target.boundElements = [...((target.boundElements as unknown[]) ?? []), { type: 'arrow', id }];
    }
    return id;
  }

  build(): FreeElement[] {
    return this.elements.map((el, i) => ({ ...el, index: fractionalIndex(i) }));
  }

  private get(id: string): Base {
    const el = this.elements.find((e) => e.id === id);
    if (!el) throw new Error(`no element ${id}`);
    return el;
  }

  private push(el: Base): void {
    this.elements.push(el);
  }

  private id(): string {
    this.n += 1;
    return `${this.prefix}-${this.n}`;
  }

  private textProps(text: string, fontSize: number, fontFamily: number) {
    return { text, originalText: text, fontSize, fontFamily, lineHeight: 1.25, autoResize: true };
  }

  private common(id: string, type: string, x: number, y: number, width: number, height: number): Base {
    // Deterministic seeds keep the seeded files stable across runs.
    const seed = hash(id);
    return {
      id,
      type,
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
      angle: 0,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      seed,
      version: 1,
      versionNonce: hash(`${id}:nonce`),
      isDeleted: false,
      boundElements: null,
      updated: 1765047600000,
      link: null,
      locked: false,
    };
  }
}

/** Valid Excalidraw fractional indices for up to 62 elements: a0…a9, aA…aZ, aa…az. */
function fractionalIndex(i: number): string {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  if (i >= digits.length) throw new Error('sketch too large for simple indices');
  return `a${digits[i]}`;
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) % 2_000_000_000;
}

// ---- seeded sketches ---------------------------------------------------------------

export function gettingStartedSketch(): FreeElement[] {
  const s = new Sketch('start');
  s.text(0, 0, 'One board per feature', { fontSize: 28 });
  s.text(0, 44, 'Sketch freely here. Your AI agent will add typed cards (Phase 2).', {
    fontSize: 16,
    color: '#6b6b66',
  });
  const a = s.box(0, 110, 220, 90, 'BE contract\nGET /home', { fill: '#fff4c2', stroke: '#b88a00' });
  const b = s.box(300, 110, 220, 90, 'Logic rule', { fill: '#e3eeff', stroke: '#2563eb' });
  const c = s.box(600, 110, 180, 90, 'Screen', { fill: '#ffffff', stroke: '#475569' });
  s.arrow(a, b, { color: '#b88a00' });
  s.arrow(b, c, { color: '#2563eb' });
  return s.build();
}

export function visaDemoSketch(): FreeElement[] {
  const s = new Sketch('visa');
  s.text(0, 0, 'Visa Card Auto Renew: hand sketch (typed cards arrive in Phase 2)', {
    fontSize: 20,
    color: '#6b6b66',
  });
  const contract = s.box(0, 60, 260, 130, 'GET /home\nhomeTitle: string\nhomeSubtitle: string?', {
    fill: '#fff4c2',
    stroke: '#b88a00',
    code: true,
    fontSize: 16,
  });
  const rule = s.box(340, 60, 260, 130, 'Show subtitle only when\nauto-renew is ON', {
    fill: '#e3eeff',
    stroke: '#2563eb',
  });
  const screen = s.box(680, 30, 190, 190, 'Home\n\ntitleLabel\nsubtitleLabel\nrenewToggle', {
    stroke: '#475569',
    code: true,
    fontSize: 16,
  });
  s.arrow(contract, rule, { color: '#b88a00' });
  s.arrow(rule, screen, { color: '#2563eb' });
  s.box(340, 240, 260, 80, 'What if the card is\nalready expired?  @ai', {
    fill: '#fff7ae',
    stroke: '#a89a2e',
    fontSize: 16,
  });
  return s.build();
}

export function selfBoardSketch(): FreeElement[] {
  const s = new Sketch('self');
  s.text(0, 0, 'LogicBoard (self): what is built', { fontSize: 28 });
  s.text(0, 44, 'Updated after each step. Phase 1 = boards + canvas.', { fontSize: 16, color: '#6b6b66' });
  const core = s.box(0, 110, 250, 120, '@logicboard/core\nZod schemas\nboard store + files', {
    fill: '#ddf6f2',
    stroke: '#14b8a6',
    fontSize: 16,
  });
  const server = s.box(330, 110, 250, 120, 'logicboard (server)\nREST + WebSocket\nfile watcher + CLI', {
    fill: '#f0eaff',
    stroke: '#7c3aed',
    fontSize: 16,
  });
  const web = s.box(660, 110, 250, 120, '@logicboard/web\nsidebar + top bar\nExcalidraw canvas', {
    fill: '#e3eeff',
    stroke: '#2563eb',
    fontSize: 16,
  });
  s.arrow(core, server, { color: '#14b8a6' });
  s.arrow(server, web, { color: '#7c3aed' });
  s.box(
    0,
    280,
    910,
    150,
    'Phase 1 ✓ boards, free drawing → layout.json, live reload from disk\nPhase 2 ☐ typed cards, links, lanes, MCP tools\nPhase 3 ☐ change sets, review mode, export',
    { fill: '#fff7ae', stroke: '#a89a2e', fontSize: 18, align: 'left' },
  );
  return s.build();
}
