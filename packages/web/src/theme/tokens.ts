/**
 * Card colors as literal hex values, for Excalidraw elements (which cannot read CSS variables).
 * Keep in step with tokens.css; a test checks that the two agree.
 */
export interface CardTokens {
  canvas: string;
  surface: string;
  surface2: string;
  border: string;
  text: string;
  textMuted: string;
  inverse: string;
  inverseText: string;
  accent: Record<
    'contract' | 'screen' | 'rule' | 'function' | 'state' | 'note' | 'decision',
    { stroke: string; fill: string }
  >;
  status: Record<'new' | 'changed' | 'removed', { solid: string; tint: string }>;
  ai: { solid: string; tint: string };
}

const accents = {
  contract: '#e0b100',
  screen: '#475569',
  rule: '#3b82f6',
  function: '#8b5cf6',
  state: '#14b8a6',
  note: '#e6d670',
  decision: '#22c55e',
} as const;

export const LIGHT: CardTokens = {
  canvas: '#fafaf7',
  surface: '#ffffff',
  surface2: '#f6f5f0',
  border: '#e4e4e0',
  text: '#1d1d1b',
  textMuted: '#6b6b66',
  inverse: '#1d1d1b',
  inverseText: '#ffffff',
  accent: {
    contract: { stroke: accents.contract, fill: '#fff4c2' },
    screen: { stroke: accents.screen, fill: '#ffffff' },
    rule: { stroke: accents.rule, fill: '#e3eeff' },
    function: { stroke: accents.function, fill: '#f0eaff' },
    state: { stroke: accents.state, fill: '#ddf6f2' },
    note: { stroke: accents.note, fill: '#fff7ae' },
    decision: { stroke: accents.decision, fill: '#e3f8ea' },
  },
  status: {
    new: { solid: '#16a34a', tint: '#ddf5e4' },
    changed: { solid: '#d97706', tint: '#fdebcf' },
    removed: { solid: '#dc2626', tint: '#fde2e2' },
  },
  ai: { solid: '#6d28d9', tint: '#ede7fe' },
};

export const DARK: CardTokens = {
  canvas: '#121212',
  surface: '#1c1c1a',
  surface2: '#252522',
  border: '#34342f',
  text: '#edede8',
  textMuted: '#a3a39b',
  inverse: '#edede8',
  inverseText: '#121212',
  accent: {
    contract: { stroke: accents.contract, fill: '#3a3212' },
    screen: { stroke: '#94a3b8', fill: '#1c1c1a' },
    rule: { stroke: accents.rule, fill: '#16233d' },
    function: { stroke: accents.function, fill: '#261c3d' },
    state: { stroke: accents.state, fill: '#0f2e2a' },
    note: { stroke: accents.note, fill: '#3b3714' },
    decision: { stroke: accents.decision, fill: '#12301d' },
  },
  status: {
    new: { solid: '#16a34a', tint: '#12301d' },
    changed: { solid: '#d97706', tint: '#3a2a10' },
    removed: { solid: '#dc2626', tint: '#3a1515' },
  },
  ai: { solid: '#c4b5fd', tint: '#2e2250' },
};

// ---- dark canvas ---------------------------------------------------------------------------

/** Excalidraw draws its dark theme through this CSS filter on the whole canvas. */
const INVERT = 0.93;
// hue-rotate(180deg) matrix (CSS Filter Effects spec, cos = -1, sin = 0).
const HUE180 = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
];

function invert3(m: number[][]): number[][] {
  const [a, b, c] = m as [number[], number[], number[]];
  const det =
    a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) -
    a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) +
    a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  const cof = (r1: number[], r2: number[], i: number, j: number) => r1[i]! * r2[j]! - r1[j]! * r2[i]!;
  return [
    [cof(b, c, 1, 2) / det, -cof(a, c, 1, 2) / det, cof(a, b, 1, 2) / det],
    [-cof(b, c, 0, 2) / det, cof(a, c, 0, 2) / det, -cof(a, b, 0, 2) / det],
    [cof(b, c, 0, 1) / det, -cof(a, c, 0, 1) / det, cof(a, b, 0, 1) / det],
  ];
}
const HUE180_INV = invert3(HUE180);

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const toHex = (rgb: number[]) =>
  `#${rgb
    .map((v) =>
      Math.round(clamp(v) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const mul = (m: number[][], v: number[]) => m.map((row) => row.reduce((s, x, i) => s + x * v[i]!, 0));

/** What a color looks like on Excalidraw's dark canvas. */
export function throughDarkFilter(hex: string): string {
  const inverted = parse(hex).map((c) => INVERT + c * (1 - 2 * INVERT));
  return toHex(mul(HUE180, inverted).map(clamp));
}

/** The color to draw so that, after Excalidraw's dark filter, it shows as `hex`. */
export function forDarkCanvas(hex: string): string {
  const beforeHue = mul(HUE180_INV, parse(hex));
  return toHex(beforeHue.map((v) => (INVERT - v) / (2 * INVERT - 1)));
}

function mapColors(t: CardTokens, f: (hex: string) => string): CardTokens {
  const pair = <T extends Record<string, string>>(o: T) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)])) as T;
  return {
    canvas: f(t.canvas),
    surface: f(t.surface),
    surface2: f(t.surface2),
    border: f(t.border),
    text: f(t.text),
    textMuted: f(t.textMuted),
    inverse: f(t.inverse),
    inverseText: f(t.inverseText),
    accent: Object.fromEntries(
      Object.entries(t.accent).map(([k, v]) => [k, pair(v)]),
    ) as CardTokens['accent'],
    status: Object.fromEntries(
      Object.entries(t.status).map(([k, v]) => [k, pair(v)]),
    ) as CardTokens['status'],
    ai: pair(t.ai),
  };
}

/** Token values to draw cards with, for the current theme. */
export function cardTokens(theme: 'light' | 'dark'): CardTokens {
  return theme === 'light' ? LIGHT : mapColors(DARK, forDarkCanvas);
}
