import { describe, expect, test } from 'vitest';
import { declarationLine, exportedSymbols, langOf, typeShapes } from '../src/code/symbols.js';

const TS = `import { api } from './api';

// useHomeHeader is called below
export function useHomeHeader(card: Card) {
  const title = buildTitle(card);
  return title;
}

export const toggleAutoRenew = async (id: string) => {
  await api.put(id);
};

export class BoardStore {
  private cache = new Map();

  async apply(id: string, ops: Op[]) {
    return this.cache.get(id);
  }
}

export interface HomeResponse {
  homeTitle: string;
  homeSubtitle?: string | null;
  cards: Card[];
}

type Internal = { a: number };
`;

const DART = `import 'package:flutter/material.dart';

class HomeResponse {
  final String homeTitle;
  final String? homeSubtitle;
  final List<CardDto> cards;
  final int _secret;

  HomeResponse(this.homeTitle, this.homeSubtitle, this.cards, this._secret);
}

Future<void> toggleAutoRenew(String id) async {
  await api.put(id);
}

class HomeHeader extends StatelessWidget {
  String buildTitle(Card card) {
    return card.title;
  }
}
`;

const KOTLIN = `package app

data class HomeResponse(
    val homeTitle: String,
    val homeSubtitle: String? = null,
    val cards: List<Card>,
)

suspend fun toggleAutoRenew(id: String) {
    api.put(id)
}

class HomeViewModel {
    fun load() = Unit
}
`;

const SWIFT = `import Foundation

struct HomeResponse: Codable {
    let homeTitle: String
    let homeSubtitle: String?
    var cards: [Card]
}

func toggleAutoRenew(id: String) async throws {
    try await api.put(id)
}
`;

const PY = `from dataclasses import dataclass
from typing import Optional

@dataclass
class HomeResponse:
    home_title: str
    home_subtitle: Optional[str] = None
    _private: int = 0

def toggle_auto_renew(card_id: str) -> None:
    api.put(card_id)

async def _helper():
    pass
`;

describe('langOf', () => {
  test('by extension', () => {
    expect(['a.ts', 'b.tsx', 'c.mjs', 'd.dart', 'e.kt', 'f.swift', 'g.py', 'h.go'].map(langOf)).toEqual([
      'ts',
      'ts',
      'ts',
      'dart',
      'kotlin',
      'swift',
      'python',
      'other',
    ]);
  });
});

describe('declarationLine', () => {
  test('TypeScript functions, consts, classes, methods; not calls or comments', () => {
    expect(declarationLine(TS, 'useHomeHeader', 'ts')).toBe(4);
    expect(declarationLine(TS, 'toggleAutoRenew', 'ts')).toBe(9);
    expect(declarationLine(TS, 'BoardStore', 'ts')).toBe(13);
    expect(declarationLine(TS, 'BoardStore#apply', 'ts')).toBe(16);
    expect(declarationLine(TS, 'BoardStore.apply', 'ts')).toBe(16);
    expect(declarationLine(TS, 'HomeResponse', 'ts')).toBe(21);
    expect(declarationLine(TS, 'buildTitle', 'ts')).toBeUndefined(); // only called
    expect(declarationLine(TS, 'useHomeHeaderX', 'ts')).toBeUndefined();
  });

  test('Dart, Kotlin, Swift, Python', () => {
    expect(declarationLine(DART, 'toggleAutoRenew', 'dart')).toBe(12);
    expect(declarationLine(DART, 'HomeHeader#buildTitle', 'dart')).toBe(17);
    expect(declarationLine(DART, 'HomeResponse', 'dart')).toBe(3);
    expect(declarationLine(KOTLIN, 'toggleAutoRenew', 'kotlin')).toBe(9);
    expect(declarationLine(KOTLIN, 'HomeViewModel#load', 'kotlin')).toBe(14);
    expect(declarationLine(SWIFT, 'toggleAutoRenew', 'swift')).toBe(9);
    expect(declarationLine(PY, 'toggle_auto_renew', 'python')).toBe(10);
    expect(declarationLine(PY, 'HomeResponse', 'python')).toBe(5);
  });

  test('unknown languages use every pattern', () => {
    expect(declarationLine('def run():\n  pass', 'run', 'other')).toBe(1);
  });
});

describe('exportedSymbols', () => {
  test('public top-level declarations only', () => {
    expect(exportedSymbols(TS, 'ts').map((s) => `${s.kind}:${s.name}`)).toEqual([
      'function:useHomeHeader',
      'function:toggleAutoRenew',
      'class:BoardStore',
      'type:HomeResponse',
    ]);
    expect(exportedSymbols(DART, 'dart').map((s) => s.name)).toEqual([
      'HomeResponse',
      'toggleAutoRenew',
      'HomeHeader',
    ]);
    expect(exportedSymbols(PY, 'python').map((s) => s.name)).toEqual(['HomeResponse', 'toggle_auto_renew']);
    expect(exportedSymbols(KOTLIN, 'kotlin').map((s) => s.name)).toEqual([
      'HomeResponse',
      'toggleAutoRenew',
      'HomeViewModel',
    ]);
  });
});

describe('typeShapes', () => {
  const fields = (src: string, lang: Parameters<typeof typeShapes>[1], name = 'HomeResponse') =>
    typeShapes(src, lang)
      .find((s) => s.name === name)
      ?.fields.map((f) => `${f.name}: ${f.type}${f.nullable ? '?' : ''}`);

  test('TypeScript interfaces and object types', () => {
    expect(fields(TS, 'ts')).toEqual(['homeTitle: string', 'homeSubtitle: string?', 'cards: Card[]']);
    expect(fields(TS, 'ts', 'Internal')).toEqual(['a: number']);
  });

  test('Dart classes skip private fields', () => {
    expect(fields(DART, 'dart')).toEqual([
      'homeTitle: String',
      'homeSubtitle: String?',
      'cards: List<CardDto>',
    ]);
  });

  test('Kotlin data classes, Swift structs, Python dataclasses', () => {
    expect(fields(KOTLIN, 'kotlin')).toEqual([
      'homeTitle: String',
      'homeSubtitle: String?',
      'cards: List<Card>',
    ]);
    expect(fields(SWIFT, 'swift')).toEqual(['homeTitle: String', 'homeSubtitle: String?', 'cards: [Card]']);
    expect(fields(PY, 'python')).toEqual(['home_title: str', 'home_subtitle: str?']);
  });
});
