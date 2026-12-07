import {
  METRICS,
  cardGeometry,
  noteGeometry,
  type Card,
  type Note,
  type Status,
} from '@logicboard/core/browser';
import type { CardTokens } from '../../theme/tokens';
import { FONT, charsFor, cut, cutMiddle, wrap } from './text';
import type { LbTag, RenderContext, Skeleton, SkeletonBase } from './types';

type Box = { x: number; y: number; w: number; h: number };
type Shown = 'new' | 'changed' | 'removed';

const shown = (s: Status | undefined, ctx: RenderContext): Shown | undefined =>
  ctx.badges && s && s !== 'unchanged' ? s : undefined;

/** Opacity of a card or note: removed ones are faded; in review mode unchanged ones are dimmed. */
export const DIMMED = 25;
function opacityOf(status: Status | undefined, ctx: RenderContext, normal = 100): number {
  if (status === 'removed') return 60;
  if (ctx.review && (!status || status === 'unchanged')) return DIMMED;
  return normal;
}

/** "homeTitle: string → number" in review mode, while the change is unreviewed. */
const diffType = (ctx: RenderContext, type: string, was: string | undefined) =>
  ctx.review && was !== undefined && was !== type ? `${was || '∅'} → ${type}` : type;

const baseName = (file: string) => file.split('/').pop() ?? file;

/**
 * Cut a row label to fit. For "name: was → now" the old value is shortened first, then the name,
 * so the new value stays readable.
 */
function fitDiff(label: string, max: number): string {
  const at = label.lastIndexOf(' → ');
  if (at < 0 || label.length <= max) return cut(label, max);
  const tail = label.slice(at);
  const colon = label.indexOf(': ');
  const name = colon >= 0 && colon < at ? label.slice(0, colon + 2) : '';
  const was = label.slice(name.length, at);
  const room = max - tail.length - name.length;
  if (room >= 2) return name + cut(was, room) + tail;
  return tail.length + 4 > max ? cut(label, max) : cut(name.trimEnd(), max - tail.length) + tail;
}

/** Builds the elements of one card, all in one group and tagged with customData.lb. */
class CardBuilder {
  readonly out: Skeleton[] = [];
  readonly group: string;

  constructor(
    readonly id: string,
    readonly box: Box,
    readonly ctx: RenderContext,
    readonly opacity: number,
    readonly angle = 0,
  ) {
    this.group = `lb:${id}`;
  }

  get t(): CardTokens {
    return this.ctx.tokens;
  }

  private add(el: SkeletonBase, tag: Omit<LbTag, 'cardId'>, opts: { locked?: boolean } = {}) {
    let { x, y } = el;
    if (this.angle) {
      // Rotate the element's centre around the card's centre; the element itself turns by the same angle.
      const w = (el.width as number | undefined) ?? 0;
      const h = (el.height as number | undefined) ?? 0;
      const cx = this.box.x + this.box.w / 2;
      const cy = this.box.y + this.box.h / 2;
      const ex = x + w / 2 - cx;
      const ey = y + h / 2 - cy;
      const cos = Math.cos(this.angle);
      const sin = Math.sin(this.angle);
      x = cx + ex * cos - ey * sin - w / 2;
      y = cy + ex * sin + ey * cos - h / 2;
    }
    this.out.push({
      roughness: 0,
      strokeStyle: 'solid',
      fillStyle: 'solid',
      strokeWidth: 1,
      opacity: this.opacity,
      groupIds: [this.group],
      locked: opts.locked ?? false,
      ...(this.angle ? { angle: this.angle } : {}),
      ...el,
      x,
      y,
      customData: { lb: { cardId: this.id, ...tag } },
    } as Skeleton);
  }

  rect(
    id: string,
    b: Box,
    style: Record<string, unknown>,
    tag: Omit<LbTag, 'cardId'>,
    opts: { locked?: boolean } = {},
  ) {
    this.add({ id, type: 'rectangle', x: b.x, y: b.y, width: b.w, height: b.h, ...style }, tag, opts);
  }

  image(id: string, b: Box, fileId: string, tag: Omit<LbTag, 'cardId'>) {
    this.add(
      { id, type: 'image', x: b.x, y: b.y, width: b.w, height: b.h, fileId, status: 'saved', scale: [1, 1] },
      tag,
      { locked: true },
    );
  }

  shape(
    type: 'ellipse' | 'diamond',
    id: string,
    b: Box,
    style: Record<string, unknown>,
    tag: Omit<LbTag, 'cardId'>,
  ) {
    this.add({ id, type, x: b.x, y: b.y, width: b.w, height: b.h, ...style }, tag, { locked: true });
  }

  text(
    id: string,
    x: number,
    y: number,
    text: string,
    style: { size: number; font?: 'ui' | 'code'; color?: string; align?: 'left' | 'center' },
    tag: Omit<LbTag, 'cardId'> = { role: 'text' },
  ) {
    this.add(
      {
        id,
        type: 'text',
        x,
        y,
        text,
        fontSize: style.size,
        fontFamily: FONT[style.font ?? 'ui'],
        strokeColor: style.color ?? this.t.text,
        textAlign: style.align ?? 'left',
        lineHeight: 1.25,
      },
      tag,
      { locked: true },
    );
  }

  /** A small pill: NEW / CHANGED / REMOVED, a method, @ai… */
  pill(
    id: string,
    x: number,
    y: number,
    label: string,
    fill: string,
    color: string,
    tag: Omit<LbTag, 'cardId'>,
    size = 10,
  ) {
    const w = Math.round(label.length * size * 0.68 + 12);
    const h = size + 8;
    this.rect(
      id,
      { x, y, w, h },
      { backgroundColor: fill, strokeColor: fill, roundness: { type: 3, value: h / 2 } },
      tag,
      { locked: true },
    );
    this.text(`${id}:text`, x + 6, y + 3, label, { size, color }, tag);
    return w;
  }

  badge(id: string, status: Shown, right: number, y: number, tag: Omit<LbTag, 'cardId'>) {
    const label = status.toUpperCase();
    const w = Math.round(label.length * 10 * 0.68 + 12);
    this.pill(id, right - w, y, label, this.t.status[status].solid, '#ffffff', tag);
  }
}

function frameStyle(t: CardTokens, type: keyof CardTokens['accent'], radius: number) {
  return {
    strokeColor: t.accent[type].stroke,
    backgroundColor: t.accent[type].fill,
    strokeWidth: 2,
    roundness: radius ? { type: 3, value: radius } : null,
  };
}

/** Rows of fields, elements or keys: a tinted rectangle (the arrow target) plus its text. */
/** A Screen card's screenshot, fitted inside its box without stretching; a placeholder until it loads. */
function screenshot(b: CardBuilder, path: string) {
  const { x, y, w } = b.box;
  const area = { x: x + 12, y: y + METRICS.screenTopH, w: w - 24, h: METRICS.screenShotH };
  const shot = b.ctx.screenshots?.[path];
  if (shot && shot.width > 0 && shot.height > 0) {
    const scale = Math.min(area.w / shot.width, area.h / shot.height);
    const iw = Math.round(shot.width * scale);
    const ih = Math.round(shot.height * scale);
    b.image(
      `lb:${b.id}:shot`,
      { x: area.x + Math.round((area.w - iw) / 2), y: area.y + Math.round((area.h - ih) / 2), w: iw, h: ih },
      shot.fileId,
      { role: 'image' },
    );
    return;
  }
  b.rect(
    `lb:${b.id}:shot`,
    area,
    {
      strokeColor: b.t.border,
      backgroundColor: b.t.surface,
      strokeStyle: 'dashed',
      roundness: { type: 3, value: 8 },
    },
    { role: 'image' },
    { locked: true },
  );
  b.text(`lb:${b.id}:shot:text`, area.x + 12, area.y + area.h / 2 - 9, `▣ ${cutMiddle(path, 22)}`, {
    size: 12,
    color: b.t.textMuted,
  });
}

function rows(
  b: CardBuilder,
  items: Array<{ name: string; label: string; status?: Status | undefined }>,
  top: number,
  inset: number,
  font: 'ui' | 'code',
) {
  const { x, y, w } = b.box;
  const rowW = w - 2 * inset;
  if (!items.length) {
    b.text(`lb:${b.id}:empty`, x + inset + 8, y + top + 5, '(none yet)', { size: 13, color: b.t.textMuted });
    return;
  }
  items.forEach((item, i) => {
    const ry = y + top + i * METRICS.rowH;
    const status = shown(item.status, b.ctx);
    const rowId = `lb:${b.id}:row:${item.name}`;
    const tag = { role: 'row' as const, sub: item.name };
    b.rect(
      rowId,
      { x: x + inset, y: ry + 1, w: rowW, h: METRICS.rowH - 2 },
      {
        strokeColor: 'transparent',
        backgroundColor: status ? b.t.status[status].tint : 'transparent',
        roundness: { type: 3, value: 4 },
        ...(item.status === 'removed' ? { opacity: Math.min(b.opacity, 60) } : {}),
      },
      tag,
    );
    const badgeRoom = status ? Math.round(status.length * 10 * 0.68 + 12) + 10 : 0;
    const label = fitDiff(item.label, charsFor(rowW - 16 - badgeRoom, 14, font));
    b.text(
      `${rowId}:text`,
      x + inset + 8,
      ry + 5,
      label,
      {
        size: 14,
        font,
        color: item.status === 'removed' ? b.t.textMuted : b.t.text,
      },
      tag,
    );
    if (status) b.badge(`${rowId}:badge`, status, x + w - inset - 6, ry + 5, tag);
    // Struck through: removed, waiting for review.
    if (status === 'removed') {
      const textW = Math.min(rowW - 16 - badgeRoom, label.length * 14 * (font === 'code' ? 0.6 : 0.52));
      b.rect(
        `${rowId}:strike`,
        { x: x + inset + 6, y: ry + 13, w: textW + 4, h: 1.5 },
        { strokeColor: 'transparent', backgroundColor: b.t.status.removed.solid },
        tag,
        { locked: true },
      );
    }
  });
}

function cardBadge(b: CardBuilder, status: Status | undefined) {
  const s = shown(status, b.ctx);
  if (s) b.badge(`lb:${b.id}:badge`, s, b.box.x + b.box.w - 10, b.box.y - 9, { role: 'badge' });
}

export function renderCard(card: Card, pos: { x: number; y: number }, ctx: RenderContext): Skeleton[] {
  const g = cardGeometry(card);
  const box = { x: pos.x, y: pos.y, w: g.w, h: g.h };
  const b = new CardBuilder(card.id, box, ctx, opacityOf(card.status, ctx));
  const t = ctx.tokens;
  const { x, y, w, h } = box;
  const M = METRICS;
  const frameId = `lb:${card.id}:frame`;

  switch (card.type) {
    case 'contract': {
      b.rect(frameId, box, frameStyle(t, 'contract', 12), { role: 'frame' });
      const methodW = b.pill(
        `lb:${card.id}:method`,
        x + 12,
        y + 11,
        card.method,
        t.inverse,
        t.inverseText,
        { role: 'title' },
        12,
      );
      b.text(
        `lb:${card.id}:title`,
        x + 12 + methodW + 8,
        y + 11,
        cut(card.endpoint, charsFor(w - 40 - methodW, 15, 'code')),
        { size: 15, font: 'code' },
        { role: 'title' },
      );
      let top = M.headerH;
      if (card.description) {
        const lines = wrap(card.description, M.charsPerLine.body, M.maxLines.description);
        b.text(`lb:${card.id}:desc`, x + 12, y + top - 2, lines.join('\n'), { size: 13, color: t.textMuted });
        top += lines.length * M.smallLineH + 6;
      }
      rows(
        b,
        card.fields.map((f) => ({
          name: f.name,
          label: `${f.name}: ${diffType(ctx, `${f.type}${f.nullable ? '?' : ''}`, f.was)}`,
          status: f.status,
        })),
        top,
        6,
        'code',
      );
      break;
    }
    case 'state': {
      const topH = M.stateTopH;
      b.rect(
        frameId,
        { x, y: y + topH, w, h: h - topH },
        { ...frameStyle(t, 'state', 0), roundness: null },
        { role: 'frame' },
      );
      b.shape(
        'ellipse',
        `lb:${card.id}:top`,
        { x, y, w, h: topH * 2 },
        { strokeColor: t.accent.state.stroke, backgroundColor: t.accent.state.fill, strokeWidth: 2 },
        { role: 'frame' },
      );
      b.text(
        `lb:${card.id}:title`,
        x + 12,
        y + topH + 12,
        cut(card.name, charsFor(w - 24, 16, 'code')),
        { size: 16, font: 'code' },
        { role: 'title' },
      );
      rows(
        b,
        card.keys.map((k) => ({
          name: k.name,
          label: k.type || k.was ? `${k.name}: ${diffType(ctx, k.type ?? '', k.was)}` : k.name,
          status: k.status,
        })),
        topH + M.headerH,
        6,
        'code',
      );
      break;
    }
    case 'screen': {
      b.rect(
        frameId,
        box,
        {
          strokeColor: t.accent.screen.stroke,
          backgroundColor: t.accent.screen.fill,
          strokeWidth: 3,
          roundness: { type: 3, value: 28 },
        },
        { role: 'frame' },
      );
      b.rect(
        `lb:${card.id}:notch`,
        { x: x + w / 2 - 30, y: y + 8, w: 60, h: 12 },
        {
          strokeColor: t.accent.screen.stroke,
          backgroundColor: t.accent.screen.stroke,
          roundness: { type: 3, value: 6 },
        },
        { role: 'icon' },
        { locked: true },
      );
      b.text(
        `lb:${card.id}:title`,
        x + 16,
        y + 28,
        cut(card.name, charsFor(w - 80, 16, 'ui')),
        { size: 16 },
        { role: 'title' },
      );
      const n = card.elements.length;
      b.text(`lb:${card.id}:count`, x + w - 62, y + 31, `${n} el.`, { size: 12, color: t.textMuted });
      let top: number = M.screenTopH;
      if (card.screenshot) {
        screenshot(b, card.screenshot);
        top += M.screenShotH + M.pad;
      }
      rows(
        b,
        card.elements.map((e) => ({ name: e.name, label: e.name, status: e.status })),
        top,
        10,
        'ui',
      );
      break;
    }
    case 'rule': {
      b.rect(frameId, box, frameStyle(t, 'rule', 12), { role: 'frame' });
      b.shape(
        'diamond',
        `lb:${card.id}:icon`,
        { x: x + 12, y: y + 13, w: 16, h: 16 },
        { strokeColor: t.accent.rule.stroke, backgroundColor: t.accent.rule.stroke },
        { role: 'icon' },
      );
      const lines = wrap(card.text, M.charsPerLine.title, M.maxLines.ruleText);
      b.text(`lb:${card.id}:title`, x + 36, y + 11, lines.join('\n'), { size: 15 }, { role: 'title' });
      if (card.condition) {
        const cy = y + M.headerH + lines.length * M.lineH - 4;
        const cond = wrap(card.condition, M.charsPerLine.mono, M.maxLines.condition);
        const ch = cond.length * M.smallLineH + 16;
        b.rect(
          `lb:${card.id}:cond`,
          { x: x + 12, y: cy, w: w - 24, h: ch },
          { strokeColor: t.border, backgroundColor: t.surface, roundness: { type: 3, value: 6 } },
          { role: 'icon' },
          { locked: true },
        );
        b.text(`lb:${card.id}:condtext`, x + 20, cy + 8, cond.join('\n'), { size: 13, font: 'code' });
      }
      break;
    }
    case 'function': {
      const code = ctx.code?.[card.id];
      const broken = code?.state === 'missing' || code?.state === 'missing-file';
      const moved = code?.state === 'moved';
      b.rect(
        frameId,
        box,
        broken || moved
          ? {
              ...frameStyle(t, 'function', 12),
              strokeStyle: 'dashed',
              strokeColor: t.status[broken ? 'removed' : 'changed'].solid,
            }
          : frameStyle(t, 'function', 12),
        { role: 'frame' },
      );
      b.rect(
        `lb:${card.id}:icon`,
        { x: x + 13, y: y + 12, w: 13, h: 17 },
        {
          strokeColor: t.accent.function.stroke,
          backgroundColor: t.surface,
          strokeWidth: 2,
          roundness: { type: 3, value: 2 },
        },
        { role: 'icon' },
        { locked: true },
      );
      b.text(
        `lb:${card.id}:title`,
        x + 36,
        y + 11,
        cut(`${card.name}()`, charsFor(w - 48, 15, 'code')),
        { size: 15, font: 'code' },
        { role: 'title' },
      );
      // Where the code is now: the real line, or a warning when the symbol is gone or moved.
      const line = code && (code.state === 'ok' || code.state === 'line') ? code.line : card.line;
      const path = `${card.file}${line ? `:${line}` : ''}`;
      const room = charsFor(w - 24, 12, 'code');
      b.text(
        `lb:${card.id}:path`,
        x + 12,
        y + M.headerH - 2,
        broken
          ? cut(`⚠ ${code.state === 'missing-file' ? 'no file' : 'not in'} ${baseName(card.file)}`, room)
          : moved
            ? cut(`⚠ moved to ${baseName(code.file)}`, room)
            : cutMiddle(path, room),
        {
          size: 12,
          font: 'code',
          color: broken ? t.status.removed.solid : moved ? t.status.changed.solid : t.accent.function.stroke,
        },
        { role: 'title' },
      );
      if (card.description) {
        const lines = wrap(card.description, M.charsPerLine.body, M.maxLines.description);
        b.text(`lb:${card.id}:desc`, x + 12, y + M.headerH + 22, lines.join('\n'), {
          size: 13,
          color: t.textMuted,
        });
      }
      break;
    }
    case 'decision': {
      b.rect(frameId, box, frameStyle(t, 'decision', 12), { role: 'frame' });
      b.shape(
        'ellipse',
        `lb:${card.id}:icon`,
        { x: x + 12, y: y + 14, w: 18, h: 18 },
        { strokeColor: t.accent.decision.stroke, backgroundColor: t.accent.decision.stroke },
        { role: 'icon' },
      );
      b.text(`lb:${card.id}:check`, x + 16, y + 13, '✓', { size: 13, color: '#ffffff' });
      const lines = wrap(card.text, M.charsPerLine.title, M.maxLines.decision);
      b.text(`lb:${card.id}:title`, x + 38, y + 13, lines.join('\n'), { size: 15 }, { role: 'title' });
      const ry = y + M.pad + 24 + lines.length * M.lineH - 18;
      const reason = wrap(card.reason, M.charsPerLine.body, M.maxLines.reason);
      b.text(`lb:${card.id}:reason`, x + 12, ry, reason.join('\n'), { size: 13, color: t.textMuted });
      b.text(
        `lb:${card.id}:date`,
        x + 12,
        ry + reason.length * M.smallLineH + 6,
        `${card.date}${card.by ? ` · ${card.by}` : ''}`,
        { size: 12, color: t.textMuted },
      );
      break;
    }
  }
  cardBadge(b, card.status);
  return b.out;
}

/** Notes: a sticky turned by about −2°, with an @ai / @me chip and open / answered state. */
export function renderNote(note: Note, pos: { x: number; y: number }, ctx: RenderContext): Skeleton[] {
  const g = noteGeometry(note);
  const box = { x: pos.x, y: pos.y, w: g.w, h: g.h };
  const jitter = ((parseInt(note.id.slice(1), 10) * 37) % 21) / 10 - 1; // −1…+1, stable per id
  const angle = ((-2 + jitter) * Math.PI) / 180;
  const b = new CardBuilder(note.id, box, ctx, opacityOf(note.status, ctx, note.resolved ? 75 : 100), angle);
  const t = ctx.tokens;
  const M = METRICS;
  b.rect(
    `lb:${note.id}:frame`,
    box,
    { strokeColor: t.accent.note.stroke, backgroundColor: t.accent.note.fill, strokeWidth: 1 },
    { role: 'frame' },
  );
  const lines = wrap(note.text, M.charsPerLine.note, M.maxLines.note);
  b.text(`lb:${note.id}:title`, box.x + 12, box.y + 12, lines.join('\n'), { size: 15 }, { role: 'title' });
  let by = box.y + 12 + lines.length * M.lineH + 4;
  if (note.answer) {
    const ans = wrap(`↳ ${note.answer}`, M.charsPerLine.note, 3);
    b.text(`lb:${note.id}:answer`, box.x + 12, by, ans.join('\n'), { size: 13, color: t.textMuted });
    by += ans.length * M.smallLineH + 8;
  }
  const chipY = box.y + box.h - 28;
  const ai = note.assignee === 'ai';
  b.pill(
    `lb:${note.id}:assignee`,
    box.x + 12,
    chipY,
    ai ? '@ai' : '@me',
    ai ? t.ai.solid : t.inverse,
    ai ? '#ffffff' : t.inverseText,
    { role: 'badge' },
    11,
  );
  b.text(`lb:${note.id}:state`, box.x + box.w - 74, chipY + 2, note.resolved ? 'answered' : 'open', {
    size: 12,
    color: t.textMuted,
  });
  cardBadge(b, note.status);
  return b.out;
}
