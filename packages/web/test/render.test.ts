import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BoardOp,
  Board,
  Layout,
  METRICS,
  SCHEMA_VERSION,
  applyOp,
  cardGeometry,
  type BoardOpInput,
} from '@logicboard/core/browser';
import { describe, expect, test } from 'vitest';
import { cut, cutMiddle, wrap } from '../src/canvas/render/text';
import { renderBoard } from '../src/canvas/render/scene';
import type { Skeleton } from '../src/canvas/render/types';
import { DARK, LIGHT, cardTokens, forDarkCanvas, throughDarkFilter } from '../src/theme/tokens';

const NOW = new Date('2026-12-06T19:00:00.000Z');

function board(ops: BoardOpInput[], author: 'ai' | 'human' = 'ai'): Board {
  const b = Board.parse({
    schemaVersion: SCHEMA_VERSION,
    id: 'visa',
    title: 'Visa',
    updatedAt: NOW.toISOString(),
  });
  for (const op of ops) applyOp(b, BoardOp.parse(op), { author, now: NOW });
  return b;
}

const VISA: BoardOpInput[] = [
  {
    op: 'upsertContract',
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: string', 'homeSubtitle: string?'],
  },
  { op: 'upsertScreen', name: 'Home', elements: ['titleLabel', 'subtitleLabel', 'renewToggle'] },
  {
    op: 'upsertRule',
    text: 'Show subtitle only when auto-renew is ON',
    condition: 'card.autoRenew === true',
    affects: ['Home.subtitleLabel'],
  },
  { op: 'link', from: 'c1.homeSubtitle', to: 's1.subtitleLabel', type: 'displays' },
  { op: 'addNote', text: 'Hide when expired?', on: 'r1' },
];

const layoutFor = (b: Board) =>
  Layout.parse({
    schemaVersion: SCHEMA_VERSION,
    positions: Object.fromEntries([...b.cards, ...b.notes].map((c, i) => [c.id, { x: i * 380, y: 0 }])),
  });

const render = (b: Board, badges = true) => renderBoard(b, layoutFor(b), { tokens: LIGHT, badges });
const byId = (els: Skeleton[]) => new Map(els.map((e) => [e.id, e]));

describe('text fitting', () => {
  test('cut, cutMiddle, wrap', () => {
    expect(cut('homeSubtitleLabel', 8)).toBe('homeSub…');
    expect(cutMiddle('src/features/home/hooks/useHomeHeader.ts', 32)).toBe('src/features/…/useHomeHeader.ts');
    expect(cutMiddle('src/useHomeHeader.ts', 32)).toBe('src/useHomeHeader.ts');
    expect(wrap('Show subtitle only when auto-renew is ON', 16, 3)).toEqual([
      'Show subtitle',
      'only when',
      'auto-renew is ON',
    ]);
    expect(wrap('a b c d e f g h i j k l m n o p', 5, 2)).toEqual(['a b c', 'd e …']);
  });
});

describe('card elements', () => {
  test('deterministic ids, one group per card, every element tagged', () => {
    const els = render(board(VISA));
    expect(render(board(VISA))).toEqual(els);
    for (const el of els) expect(el.customData.lb.cardId).toBeTruthy();
    const ids = byId(els);
    for (const id of [
      'lb:c1:frame',
      'lb:c1:row:homeTitle',
      'lb:c1:row:homeSubtitle',
      'lb:s1:frame',
      'lb:s1:row:renewToggle',
      'lb:r1:frame',
      'lb:n1:frame',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
    const c1 = els.filter((e) => e.customData.lb.cardId === 'c1');
    expect(new Set(c1.map((e) => JSON.stringify(e.groupIds)))).toEqual(new Set(['["lb:c1"]']));
    // Text never steals the click from the card (it is locked); frames and rows can be selected.
    expect(c1.filter((e) => e.type === 'text').every((e) => e.locked)).toBe(true);
    expect(ids.get('lb:c1:frame')!.locked).toBe(false);
    expect(els.filter(() => new Set(els.map((x) => x.id)).size !== els.length)).toEqual([]);
  });

  test('rows sit at the shared metrics so arrows and layout agree', () => {
    const ids = byId(render(board(VISA)));
    expect(ids.get('lb:c1:row:homeTitle')).toMatchObject({ x: 6, y: 43, width: 248, height: 26 });
    expect(ids.get('lb:c1:row:homeSubtitle:text')).toMatchObject({ text: 'homeSubtitle: string?' });
    expect(ids.get('lb:s1:frame')).toMatchObject({ width: 200, height: 434 });
  });

  test('status badges and row tints; none for human edits or with badges off', () => {
    const ids = byId(render(board(VISA)));
    expect(ids.get('lb:c1:badge:text')).toMatchObject({ text: 'NEW' });
    expect(ids.get('lb:c1:row:homeTitle')).toMatchObject({ backgroundColor: LIGHT.status.new.tint });
    const human = render(board(VISA, 'human'));
    expect(human.some((e) => e.id.endsWith(':badge'))).toBe(false);
    expect(render(board(VISA), false).some((e) => e.id.endsWith(':badge'))).toBe(false);
  });

  test('removed cards are faded and marked', () => {
    const b = board(VISA, 'human');
    applyOp(b, BoardOp.parse({ op: 'removeCard', cardId: 'c1' }), { author: 'ai', now: NOW });
    const ids = byId(render(b));
    expect(ids.get('lb:c1:frame')).toMatchObject({ opacity: 60 });
    expect(ids.get('lb:c1:badge:text')).toMatchObject({ text: 'REMOVED' });
  });

  test('each card type draws its own shape', () => {
    const b = board([
      ...VISA,
      {
        op: 'upsertFunction',
        name: 'useHomeHeader',
        file: 'src/features/home/hooks/useHomeHeader.ts',
        line: 12,
      },
      { op: 'upsertState', name: 'cardStore', keys: ['autoRenew: boolean'] },
      { op: 'addDecision', text: 'Hide, do not remove', reason: 'Stable height' },
    ]);
    const ids = byId(render(b));
    expect(ids.get('lb:c1:method:text')).toMatchObject({ text: 'GET' });
    expect(ids.get('lb:s1:notch')).toBeDefined();
    expect(ids.get('lb:r1:icon')).toMatchObject({ type: 'diamond' });
    expect(ids.get('lb:r1:condtext')).toMatchObject({ text: 'card.autoRenew === true' });
    expect(ids.get('lb:f1:path')!.text).toMatch(/useHomeHeader\.ts:12$/);
    expect(ids.get('lb:st1:top')).toMatchObject({ type: 'ellipse' });
    expect(ids.get('lb:d1:check')).toMatchObject({ text: '✓' });
    expect(ids.get('lb:n1:frame')!.angle).toBeLessThan(0);
    expect(ids.get('lb:n1:assignee:text')).toMatchObject({ text: '@me' });
  });
});

describe('review mode', () => {
  const reviewed = () => {
    const b = board(
      [
        {
          op: 'upsertContract',
          method: 'GET',
          endpoint: '/home',
          fields: ['homeTitle: string', 'old: string'],
        },
        { op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] },
        { op: 'link', from: 'c1.homeTitle', to: 's1.titleLabel', type: 'displays' },
      ],
      'human',
    );
    for (const op of [
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/home',
        fields: ['homeTitle: number'],
        mode: 'replace',
      },
    ] as BoardOpInput[])
      applyOp(b, BoardOp.parse(op), { author: 'ai', now: NOW });
    return b;
  };

  test('unchanged cards and links dim; changed ones keep full opacity', () => {
    const b = reviewed();
    const ids = byId(renderBoard(b, layoutFor(b), { tokens: LIGHT, badges: true, review: true }));
    expect(ids.get('lb:s1:frame')).toMatchObject({ opacity: 25 });
    expect(ids.get('lb:c1:frame')?.opacity ?? 100).toBe(100);
    const link = [...ids.values()].find((e) => e.id.startsWith('lb:link:'));
    expect(link).toMatchObject({ opacity: 25 });
    // Outside review mode nothing is dimmed.
    const plain = byId(render(b));
    expect(plain.get('lb:s1:frame')?.opacity ?? 100).toBe(100);
  });

  test('changed rows show was → now; removed rows are struck through', () => {
    const b = reviewed();
    const ids = byId(renderBoard(b, layoutFor(b), { tokens: LIGHT, badges: true, review: true }));
    expect(ids.get('lb:c1:row:homeTitle:text')?.text).toMatch(/^homeTit.* → number$/);
    expect(ids.has('lb:c1:row:old:strike')).toBe(true);
    expect(byId(render(b)).get('lb:c1:row:homeTitle:text')).toMatchObject({ text: 'homeTitle: number' });
  });
});

describe('code warnings on function cards', () => {
  const fnBoard = () =>
    board(
      [{ op: 'upsertFunction', name: 'useHomeHeader', file: 'src/home/useHomeHeader.ts', line: 4 }],
      'human',
    );
  const draw = (code: Parameters<typeof renderBoard>[2]['code']) => {
    const b = fnBoard();
    return byId(renderBoard(b, layoutFor(b), { tokens: LIGHT, badges: true, code }));
  };

  test('found: the path shows the real line', () => {
    expect(draw({ f1: { state: 'line', line: 9 } }).get('lb:f1:path')).toMatchObject({
      text: 'src/home/useHomeHeader.ts:9',
    });
  });

  test('missing or moved: dashed frame in the status color and a warning', () => {
    const missing = draw({ f1: { state: 'missing' } });
    expect(missing.get('lb:f1:frame')).toMatchObject({
      strokeStyle: 'dashed',
      strokeColor: LIGHT.status.removed.solid,
    });
    expect(missing.get('lb:f1:path')?.text).toMatch(/^⚠ not in useHomeHeader/);
    const moved = draw({ f1: { state: 'moved', file: 'src/a.ts', line: 2 } });
    expect(moved.get('lb:f1:path')).toMatchObject({ text: '⚠ moved to a.ts' });
    expect(moved.get('lb:f1:frame')).toMatchObject({ strokeColor: LIGHT.status.changed.solid });
    expect(draw(undefined).get('lb:f1:frame')?.strokeStyle).not.toBe('dashed');
  });
});

describe('links and lanes', () => {
  test('arrows bind to rows, use the source color, and carry a label', () => {
    const ids = byId(render(board(VISA)));
    const displays = ids.get('lb:link:l2')!;
    expect(displays).toMatchObject({
      type: 'arrow',
      start: { id: 'lb:c1:row:homeSubtitle' },
      end: { id: 'lb:s1:row:subtitleLabel' },
      strokeColor: LIGHT.accent.contract.stroke,
      label: { text: 'displays · NEW' },
    });
    expect(ids.get('lb:link:l1')).toMatchObject({
      start: { id: 'lb:r1:frame' },
      end: { id: 'lb:s1:row:subtitleLabel' },
    });
    expect(ids.get('lb:noteon:n1')).toMatchObject({ strokeStyle: 'dashed', end: { id: 'lb:r1:frame' } });
  });

  test('lane titles and dividers are locked background', () => {
    const lanes = render(board(VISA)).filter((e) => e.customData.lb.role === 'lane');
    expect(lanes.map((e) => e.id)).toEqual([
      'lb:lane:0:title',
      'lb:lane:1:title',
      'lb:lane:2:title',
      'lb:lane:1:divider',
      'lb:lane:2:divider',
    ]);
    expect(lanes.every((e) => e.locked)).toBe(true);
  });

  test('cards without a position are skipped', () => {
    const b = board(VISA);
    const els = renderBoard(b, Layout.parse({ schemaVersion: SCHEMA_VERSION }), {
      tokens: LIGHT,
      badges: true,
    });
    expect(els).toEqual([]);
  });
});

describe('tokens', () => {
  test('tokens.ts matches tokens.css', () => {
    const css = readFileSync(join(__dirname, '../src/theme/tokens.css'), 'utf8');
    const [light, dark] = css.split("[data-theme='dark']");
    const v = (block: string, name: string) =>
      new RegExp(`--lb-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1]?.toLowerCase();
    for (const type of ['contract', 'rule', 'function', 'state', 'note', 'decision'] as const) {
      expect(LIGHT.accent[type].fill, type).toBe(v(light!, `${type}-bg`));
      expect(DARK.accent[type].fill, type).toBe(v(dark!, `${type}-bg`));
    }
    expect(LIGHT.text).toBe(v(light!, 'text'));
    expect(DARK.text).toBe(v(dark!, 'text'));
    expect(DARK.ai.tint).toBe(v(dark!, 'ai-bg'));
  });

  test("dark cards survive Excalidraw's dark filter with their real colors", () => {
    const near = (a: string, b: string) => {
      const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
      return p(a).every((x, i) => Math.abs(x - p(b)[i]!) <= 12);
    };
    // Fills, text and borders come through (nearly) exact. Very saturated accents lose some
    // saturation: invert(93%) cannot reach them, so they get the closest color it can.
    const fills = [
      DARK.surface,
      DARK.text,
      DARK.textMuted,
      DARK.border,
      ...Object.values(DARK.accent).map((a) => a.fill),
      ...Object.values(DARK.status).map((s) => s.tint),
    ];
    for (const hex of fills) {
      expect(near(throughDarkFilter(forDarkCanvas(hex)), hex), hex).toBe(true);
    }
    expect(cardTokens('light')).toBe(LIGHT);
    expect(cardTokens('dark').accent.contract.fill).toBe(forDarkCanvas(DARK.accent.contract.fill));
  });
});

describe('Screen card screenshots (FR-10)', () => {
  const withShot = () =>
    board([{ op: 'upsertScreen', name: 'Home', elements: ['titleLabel'], screenshot: 'assets/shot-s1.png' }]);

  test('the card grows by the picture box and the rows move below it', () => {
    const plain = cardGeometry(
      board([{ op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] }]).cards[0]!,
    );
    const shot = cardGeometry(withShot().cards[0]!);
    expect(shot.rows[0]!.y - plain.rows[0]!.y).toBe(METRICS.screenShotH + METRICS.pad);
    expect(shot.h).toBeGreaterThan(plain.h);
  });

  test('a loaded picture is fitted inside the box without stretching; a placeholder until then', () => {
    const b = withShot();
    const placeholder = render(b).find((e) => e.id === 'lb:s1:shot')!;
    expect(placeholder.type).toBe('rectangle');

    const els = renderBoard(b, layoutFor(b), {
      tokens: LIGHT,
      badges: true,
      screenshots: { 'assets/shot-s1.png': { fileId: 'f1', width: 1170, height: 2532 } }, // a phone screenshot
    });
    const img = els.find((e) => e.id === 'lb:s1:shot')!;
    expect(img).toMatchObject({
      type: 'image',
      fileId: 'f1',
      locked: true,
      customData: { lb: { role: 'image' } },
    });
    const w = img.width as number;
    const h = img.height as number;
    expect(h).toBe(METRICS.screenShotH); // tall picture: limited by height
    expect(Math.abs(w / h - 1170 / 2532)).toBeLessThan(0.01);
    expect(w).toBeLessThanOrEqual(METRICS.screenW - 24);
  });
});
