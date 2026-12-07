import { describe, expect, test } from 'vitest';
import { matchContract, sameType } from '../src/sync.js';

describe('sameType across languages', () => {
  test('scalars, lists, nullability marker', () => {
    expect(sameType('string', 'String')).toBe(true);
    expect(sameType('number', 'int')).toBe(true);
    expect(sameType('number', 'double')).toBe(true);
    expect(sameType('boolean', 'Bool')).toBe(true);
    expect(sameType('Card[]', 'List<Card>')).toBe(true);
    expect(sameType('Card[]', '[Card]')).toBe(true);
    expect(sameType('string?', 'String')).toBe(true);
    expect(sameType('string', 'number')).toBe(false);
    expect(sameType('Card[]', 'Card')).toBe(false);
  });
});

describe('matchContract', () => {
  const contract = (id: string, method: string, endpoint: string, fields: string[]) =>
    ({
      id,
      type: 'contract',
      method,
      endpoint,
      fields: fields.map((name) => ({ name, type: 'string', nullable: false })),
    }) as never;
  const home = contract('c1', 'GET', '/home', ['homeTitle', 'cards']);
  const renew = contract('c2', 'PUT', '/cards/:id/auto-renew', ['enabled']);
  const shape = (name: string, fields: string[]) => ({
    name,
    line: 1,
    fields: fields.map((f) => ({ name: f, type: 'string', nullable: false })),
  });

  test('by name: HomeResponse ↔ GET /home, AutoRenewRequest ↔ PUT …/auto-renew', () => {
    expect(matchContract(shape('HomeResponse', ['x']), [home, renew])).toBe(home);
    expect(matchContract(shape('AutoRenewRequest', ['enabled']), [home, renew])).toBe(renew);
    expect(matchContract(shape('HomeDto', []), [home, renew])).toBe(home);
  });

  test('by shared fields when the name says nothing (snake_case too)', () => {
    expect(matchContract(shape('Payload', ['home_title', 'cards', 'extra']), [home, renew])).toBe(home);
    expect(matchContract(shape('Unrelated', ['a', 'b']), [home, renew])).toBeUndefined();
  });
});
