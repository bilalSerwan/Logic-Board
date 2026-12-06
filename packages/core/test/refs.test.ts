import { describe, expect, test } from 'vitest';
import { resolveRef, splitRef } from '../src/index.js';
import { run, visaBoard } from './fixtures.js';

describe('refs', () => {
  const b = visaBoard();
  run(b, { op: 'upsertFunction', name: 'useHomeHeader', file: 'src/useHomeHeader.ts' });

  test('splitRef splits on the first dot only', () => {
    expect(splitRef('c1.user.address.city')).toEqual({ id: 'c1', sub: 'user.address.city' });
    expect(splitRef('c1')).toEqual({ id: 'c1' });
  });

  test.each([
    ['c1', 'c1'],
    ['s1.subtitleLabel', 's1.subtitleLabel'],
    ['Home.subtitleLabel', 's1.subtitleLabel'],
    ['GET /home.homeSubtitle', 'c1.homeSubtitle'],
    ['/home', 'c1'],
    ['useHomeHeader', 'f1'],
    ['useHomeHeader()', 'f1'],
    [' Home ', 's1'],
  ])('%s → %s', (input, ref) => expect(resolveRef(b, input).ref).toBe(ref));

  test('a wrong row lists the rows and suggests the closest', () => {
    expect(() => resolveRef(b, 's1.subtitle')).toThrow(
      '"s1.subtitle" not found; Home has: titleLabel, subtitleLabel, renewToggle. Did you mean "subtitleLabel"?',
    );
  });

  test('an unknown id or name lists the cards', () => {
    expect(() => resolveRef(b, 'c9')).toThrow(
      /"c9" not found on this board. Cards: c1 \(contract "GET \/home"\), s1 \(screen "Home"\)/,
    );
    expect(() => resolveRef(b, 'Profile.avatar')).toThrow(/Nothing on this board is called "Profile.avatar"/);
  });

  test('notes resolve only when allowed', () => {
    run(b, { op: 'addNote', text: 'q' });
    expect(resolveRef(b, 'n1', { allowNotes: true }).ref).toBe('n1');
    expect(() => resolveRef(b, 'n1')).toThrow(/not found/);
  });
});
