import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FreeSync, hasLocalChanges, mergeScene, versionsOf, type SceneElement } from '../src/canvas/sync.js';

const el = (id: string, version: number, extra: Partial<SceneElement> = {}): SceneElement => ({
  id,
  version,
  ...extra,
});

describe('mergeScene', () => {
  test('higher version wins; ties go to the server', () => {
    const local = [el('a', 3), el('b', 1), el('c', 2)];
    const remote = [el('a', 2), el('b', 4), el('c', 2, { type: 'remote' })];
    const { elements, hasUnsent } = mergeScene(local, remote, versionsOf(remote));
    expect(elements).toEqual([el('a', 3), el('b', 4), el('c', 2, { type: 'remote' })]);
    expect(hasUnsent).toBe(true);
  });

  test('keeps new local elements, drops ones deleted remotely', () => {
    const synced = new Map([
      ['gone', 1],
      ['kept', 1],
    ]);
    const local = [el('gone', 1), el('kept', 1), el('fresh', 1), el('fresh-deleted', 2, { isDeleted: true })];
    const { elements, hasUnsent } = mergeScene(local, [el('kept', 1)], synced);
    expect(elements.map((e) => e.id)).toEqual(['kept', 'fresh']);
    expect(hasUnsent).toBe(true);
  });

  test('a local edit survives a remote delete', () => {
    const { elements } = mergeScene([el('a', 5)], [], new Map([['a', 4]]));
    expect(elements).toEqual([el('a', 5)]);
  });

  test('nothing local → remote as-is, nothing unsent', () => {
    const remote = [el('a', 1), el('b', 1)];
    expect(mergeScene([], remote, new Map())).toEqual({ elements: remote, hasUnsent: false });
  });
});

describe('hasLocalChanges', () => {
  const synced = new Map([
    ['a', 1],
    ['b', 2],
  ]);
  test('same versions → no change', () =>
    expect(hasLocalChanges([el('a', 1), el('b', 2)], synced)).toBe(false));
  test('edited', () => expect(hasLocalChanges([el('a', 2), el('b', 2)], synced)).toBe(true));
  test('added', () => expect(hasLocalChanges([el('a', 1), el('b', 2), el('c', 1)], synced)).toBe(true));
  test('deleted (flag)', () =>
    expect(hasLocalChanges([el('a', 2, { isDeleted: true }), el('b', 2)], synced)).toBe(true));
  test('missing', () => expect(hasLocalChanges([el('a', 1)], synced)).toBe(true));
  test('added then deleted before sync → no change', () =>
    expect(hasLocalChanges([el('a', 1), el('b', 2), el('x', 3, { isDeleted: true })], synced)).toBe(false));
});

describe('FreeSync', () => {
  let scene: SceneElement[];
  let sent: Array<{ baseRev: number; elements: SceneElement[] }>;
  let sync: FreeSync<SceneElement>;
  let online: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    scene = [el('a', 1)];
    sent = [];
    online = true;
    sync = new FreeSync({
      boardId: 'b',
      rev: 1,
      elements: scene,
      getElements: () => scene,
      setElements: (els) => {
        scene = els;
      },
      getFiles: () => ({}),
      send: (msg) => {
        if (online) sent.push(msg);
        return online;
      },
      debounceMs: 100,
    });
  });
  afterEach(() => vi.useRealTimers());

  test('debounces local edits into one send with the current rev', () => {
    scene = [el('a', 2)];
    sync.onLocalChange();
    scene = [el('a', 3)];
    sync.onLocalChange();
    vi.advanceTimersByTime(99);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([expect.objectContaining({ baseRev: 1, elements: [el('a', 3)] })]);
  });

  test('no change → no send (e.g. onChange after applying a remote scene)', () => {
    sync.onLocalChange();
    vi.runAllTimers();
    expect(sent).toHaveLength(0);
  });

  test('one send in flight; edits during it go out after the ack with the new rev', () => {
    scene = [el('a', 2)];
    sync.flush();
    scene = [el('a', 3)];
    sync.onLocalChange();
    vi.runAllTimers();
    expect(sent).toHaveLength(1);
    sync.onAck(2);
    vi.runAllTimers();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ baseRev: 2, elements: [el('a', 3)] });
  });

  test('conflict: unsent local element survives the fresh snapshot and is resent', () => {
    scene = [el('a', 1), el('new', 1)];
    sync.flush();
    sync.onConflict();
    sync.onRemote({ rev: 5, elements: [el('a', 1), el('other', 1)] });
    expect(scene.map((e) => e.id)).toEqual(['a', 'other', 'new']);
    vi.runAllTimers();
    expect(sent.at(-1)).toMatchObject({ baseRev: 5 });
    expect(sent.at(-1)?.elements.map((e) => e.id)).toEqual(['a', 'other', 'new']);
  });

  test('remote snapshots wait while the pointer is down', () => {
    sync.setPointerDown(true);
    sync.onRemote({ rev: 3, elements: [el('a', 1), el('b', 1)] });
    expect(scene.map((e) => e.id)).toEqual(['a']);
    sync.setPointerDown(false);
    expect(scene.map((e) => e.id)).toEqual(['a', 'b']);
    expect(sync.rev).toBe(3);
  });

  test('deleted elements are not sent; the server drops them', () => {
    scene = [el('a', 2, { isDeleted: true })];
    sync.flush();
    expect(sent[0]?.elements).toEqual([]);
  });

  test('offline: nothing is lost, it is sent once possible', () => {
    online = false;
    scene = [el('a', 2)];
    sync.flush();
    online = true;
    sync.onLocalChange();
    vi.runAllTimers();
    expect(sent).toHaveLength(1);
  });

  test('markDirty forces a send even when elements did not change (image upload finished)', () => {
    sync.markDirty();
    vi.runAllTimers();
    expect(sent).toHaveLength(1);
  });

  test('dispose while the canvas is tearing down (empty scene) never sends a delete-all', () => {
    sync.onLocalChange(scene);
    vi.runAllTimers();
    scene = [];
    sync.dispose();
    expect(sent).toHaveLength(0);
  });

  test('dispose sends a pending edit using the scene from the last onChange', () => {
    const edited = [el('a', 2)];
    sync.onLocalChange(edited);
    scene = [];
    sync.dispose();
    expect(sent).toEqual([expect.objectContaining({ elements: edited })]);
  });
});
