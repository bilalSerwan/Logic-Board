import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BoardStore, Layout } from '@logicboard/core';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { exportCommand, findRoot, init, parseArgs } from '../src/cli.js';
import { gettingStartedSketch, selfBoardSketch } from '../src/sketch.js';
import { tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
});
afterEach(() => cleanup());

describe('parseArgs', () => {
  test('defaults to start', () => {
    expect(parseArgs([])).toMatchObject({ command: 'start', positional: [] });
  });
  test('commands and options', () => {
    expect(parseArgs(['init', '--cwd', '/x'])).toMatchObject({ command: 'init', cwd: '/x' });
    expect(parseArgs(['--port', '5000', '--no-open'])).toMatchObject({
      command: 'start',
      port: 5000,
      open: false,
    });
    expect(parseArgs(['export', 'visa', '--help'])).toMatchObject({
      command: 'export',
      positional: ['visa'],
      help: true,
    });
  });
  test('rejects unknown options and bad ports', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option --nope/);
    expect(() => parseArgs(['--port', 'abc'])).toThrow(/--port/);
  });
});

describe('findRoot', () => {
  test('prefers the nearest .logicboard/, then .git, then cwd', async () => {
    const deep = join(root, 'a', 'b');
    await mkdir(deep, { recursive: true });
    expect(findRoot(deep)).toBe(deep);
    await mkdir(join(root, '.git'));
    expect(findRoot(deep)).toBe(root);
    await mkdir(join(root, 'a', '.logicboard'));
    expect(findRoot(deep)).toBe(join(root, 'a'));
  });
});

describe('init', () => {
  test('creates the workspace, a sample board and .gitignore lines; running again changes nothing', async () => {
    await writeFile(join(root, '.gitignore'), 'node_modules');
    const lines: string[] = [];
    await init(root, (l) => lines.push(l));
    expect(lines[0]).toMatch(/^Created /);
    expect(lines.join('\n')).toContain('claude mcp add logicboard -- npx logicboard mcp');

    const store = await BoardStore.open(root);
    expect(store.list().map((b) => b.title)).toEqual(['Getting started']);
    expect(store.get('getting-started').layout.free.length).toBeGreaterThan(0);
    await store.close();
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe(
      'node_modules\n.logicboard/.runtime.json\n.logicboard/exports/\n',
    );

    const again: string[] = [];
    await init(root, (l) => again.push(l));
    expect(again[0]).toMatch(/already exists/);
    const reopened = await BoardStore.open(root);
    expect(reopened.list()).toHaveLength(1);
    await reopened.close();
    expect((await readFile(join(root, '.gitignore'), 'utf8')).split('\n')).toHaveLength(4);
  });
});

describe('seeded sketches', () => {
  test.each([
    ['getting started', gettingStartedSketch],
    ['self board', selfBoardSketch],
  ])('%s: valid layout, unique ids, consistent bindings, deterministic', (_name, make) => {
    const elements = make();
    expect(() => Layout.parse({ schemaVersion: 1, free: elements })).not.toThrow();
    const ids = elements.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const byId = new Map(elements.map((e) => [e.id, e as Record<string, unknown>]));
    for (const el of elements as Array<Record<string, unknown>>) {
      if (typeof el.containerId === 'string') expect(byId.has(el.containerId)).toBe(true);
      for (const b of (el.boundElements as Array<{ id: string }> | null) ?? [])
        expect(byId.has(b.id)).toBe(true);
    }
    expect(make()).toEqual(elements);
  });
});

describe('logicboard export', () => {
  test('writes Markdown without a running server; drawn formats explain what they need', async () => {
    const { root, cleanup } = await tempRoot();
    try {
      const store = await BoardStore.open(root, { init: true });
      await store.create({ title: 'Visa Card Auto Renew' });
      await store.close();
      const lines: string[] = [];
      const path = await exportCommand(root, 'Visa Card Auto Renew', 'md', (l) => lines.push(l));
      expect(path).toBe(join(root, '.logicboard', 'exports', 'visa-card-auto-renew.md'));
      expect(await readFile(path, 'utf8')).toMatch(/^# Visa Card Auto Renew/);
      expect(lines).toEqual([`Wrote ${path}`]);
      await expect(exportCommand(root, 'visa-card-auto-renew', 'png')).rejects.toThrow(/keep the board open/);
      await expect(exportCommand(root, 'nope', 'md')).rejects.toThrow(/No board "nope"/);
      await expect(exportCommand(root, 'x', 'pdf')).rejects.toThrow(/Unknown format/);
    } finally {
      await cleanup();
    }
  });
});
