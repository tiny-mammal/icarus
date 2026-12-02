import { describe, expect, it } from 'vitest';
import {
  appendKey,
  applySuggestion,
  parseQuery,
  placesOf,
  runQuery,
  slugify,
  suggest,
  withSort,
  type QueryContext,
  type SuggestionData,
} from '../src/lib/filters';
import { EMPTY_TRACKER } from '../src/lib/tracker';
import type { DayRecord, DiaryEntry, Tracker } from '../src/lib/types';

const habits = [
  { id: 'h-run', name: 'Morning run' },
  { id: 'h-read', name: 'Read' },
  { id: 'h-old', name: 'Café', archived: true },
];
const ctx: QueryContext = { habits, scoreScale: 10 };

function entry(uid: string, date: string, content: string, extra: Partial<DiaryEntry> = {}): DiaryEntry {
  const [y, m, d] = date.split('-').map(Number);
  return { uid, title: uid, content, date: new Date(y, m - 1, d), ...extra };
}

const entries = [
  entry('a', '2023-03-04', 'Short walk by the sea.', { location: 'Lisbon' }), // Saturday
  entry('b', '2023-12-25', 'A long day. '.repeat(100), { location: 'Home' }), // Monday
  entry('c', '2024-06-12', 'Walk in the rain.'), // Wednesday
  entry('d', '2025-06-12', 'Nothing much.', { location: 'Lisbon' }), // Thursday
];

const day = (record: Partial<DayRecord>): DayRecord => ({ marks: {}, streaks: {}, ...record });
const tracker: Tracker = {
  ...EMPTY_TRACKER,
  habits,
  days: new Map([
    ['2023-03-04', day({ score: { value: 9, scale: 10 }, marks: { 'h-run': 'done' } })],
    ['2023-12-25', day({ score: { value: 2, scale: 10 }, marks: { 'h-run': 'missed' } })],
    // Scored on a scale of 5: 4 of 5 is about 8 of 10.
    ['2024-06-12', day({ score: { value: 4, scale: 5 } })],
  ]),
};
const match = { tracker, today: new Date(2026, 5, 12) };
const uids = (query: string, fallback: 'newest' | 'oldest' = 'newest') =>
  runQuery(entries, parseQuery(query, ctx), match, fallback).map((e) => e.uid);

describe('parseQuery', () => {
  it('splits filter words from the searched phrase', () => {
    const { filter, tokens } = parseQuery('rainy  score:8+ walk did:morning-run', ctx);
    expect(filter.text).toBe('rainy walk');
    expect(filter.score).toEqual([8, 10]);
    expect(filter.habits.get('h-run')).toBe('done');
    expect(tokens.map((t) => t.kind)).toEqual(['text', 'filter', 'text', 'filter']);
  });

  it('marks unknown values as invalid and bare keys as pending', () => {
    const { filter, tokens } = parseQuery('did:swimming score: sort:sideways note:hi', ctx);
    expect(tokens.map((t) => t.kind)).toEqual(['invalid', 'pending', 'invalid', 'text']);
    expect(filter.habits.size).toBe(0);
    expect(filter.text).toBe('note:hi');
  });

  it('reads ranges in every form', () => {
    const score = (v: string) => parseQuery(`score:${v}`, ctx).filter.score;
    expect(score('7')).toEqual([7, 7]);
    expect(score('4-')).toEqual([1, 4]);
    expect(score('<3')).toEqual([1, 2]);
    expect(score('>=9')).toEqual([9, 10]);
    expect(score('6-8')).toEqual([6, 8]);
    expect(score('none')).toBe('none');
    expect(parseQuery('chars:>1.5k', ctx).filter.chars).toEqual([1501, Infinity]);
  });

  it('narrows dates from years, months and days', () => {
    const { filter } = parseQuery('year:2021-2024 from:2023-03 to:2024', ctx);
    expect(filter.from).toBe('2023-03-01');
    expect(filter.to).toBe('2024-12-31');
    expect(parseQuery('to:2024-02', ctx).filter.to).toBe('2024-02-29');
    expect(parseQuery('from:2024-13', ctx).tokens[0].kind).toBe('invalid');
  });

  it('matches habits and places by name, ignoring case and accents', () => {
    expect(parseQuery('missed:CAFE', ctx).filter.habits.get('h-old')).toBe('missed');
    expect(parseQuery('in:lisbon,none', ctx).filter.places).toEqual(new Set(['lisbon', '']));
    expect(slugify('Café  de la Plaza')).toBe('cafe-de-la-plaza');
  });
});

describe('runQuery', () => {
  it('needs a phrase or a filter', () => {
    expect(uids('')).toEqual([]);
    expect(uids('w')).toEqual([]);
    expect(uids('walk')).toEqual(['c', 'a']);
  });

  it('ignores a phrase too short to search once there are filters', () => {
    expect(uids('in:lisbon w')).toEqual(['d', 'a']);
  });

  it('filters by score on the current scale, and by days without one', () => {
    expect(uids('score:8+')).toEqual(['c', 'a']);
    expect(uids('score:none')).toEqual(['d']);
  });

  it('filters by habit state, unmarked included', () => {
    expect(uids('did:morning-run')).toEqual(['a']);
    expect(uids('missed:morning-run')).toEqual(['b']);
    expect(uids('unmarked:morning-run')).toEqual(['d', 'c']);
  });

  it('filters by length, place, weekday, month and this day', () => {
    expect(uids('chars:>500')).toEqual(['b']);
    expect(uids('in:lisbon')).toEqual(['d', 'a']);
    expect(uids('in:none')).toEqual(['c']);
    expect(uids('on:weekend')).toEqual(['a']);
    expect(uids('on:mon,wed')).toEqual(['c', 'b']);
    expect(uids('month:dec')).toEqual(['b']);
    expect(uids('on:thisday')).toEqual(['d', 'c']);
    expect(uids('year:2023')).toEqual(['b', 'a']);
  });

  it('sorts as asked, or by the fallback', () => {
    expect(uids('year:2023-2025', 'oldest')).toEqual(['a', 'b', 'c', 'd']);
    expect(uids('year:2023-2025 sort:longest')[0]).toBe('b');
    expect(uids('year:2023-2025 sort:shortest')[0]).toBe('d');
    // Unscored days go last either way.
    expect(uids('year:2023-2025 sort:best')).toEqual(['a', 'c', 'b', 'd']);
    expect(uids('year:2023-2025 sort:worst')).toEqual(['b', 'c', 'a', 'd']);
  });

  it('shuffles the same way for one seed', () => {
    const shuffled = (seed: number) =>
      runQuery(entries, parseQuery('year:2023-2025 sort:shuffle', ctx), match, 'newest', seed).map((e) => e.uid);
    expect(shuffled(3)).toEqual(shuffled(3));
    expect(new Set(shuffled(3))).toEqual(new Set(['a', 'b', 'c', 'd']));
  });
});

describe('suggestions', () => {
  const data: SuggestionData = { habits, places: placesOf(entries), years: [2025, 2024, 2023], scoreScale: 10 };

  it('lists every key in an empty field', () => {
    const s = suggest('', 0, data)!;
    expect(s.completing).toBe(true);
    expect(s.items.map((i) => i.key)).toContain('score');
    expect(s.items.every((i) => i.value === '')).toBe(true);
  });

  it('offers the values of the key being typed, by value or by name', () => {
    expect(suggest('walk did:', 9, data)!.items.map((i) => i.value)).toEqual(['morning-run', 'read', 'cafe']);
    expect(suggest('in:li', 5, data)!.items.map((i) => i.value)).toEqual(['lisbon']);
    expect(suggest('score:', 6, data)!.items.map((i) => i.value)).toEqual(['10', '8+', '5-7', '4-', 'none']);
  });

  it('needs no list once a value is complete', () => {
    expect(suggest('in:lisbon', 9, data)).toBeNull();
  });

  it('offers filters a plain word could start, without taking over', () => {
    const s = suggest('mo', 2, data)!;
    expect(s.completing).toBe(false);
    expect(s.items.map((i) => `${i.key}:${i.value}`)).toEqual(['month:', 'did:morning-run']);
    expect(suggest('2024', 4, data)!.items.map((i) => `${i.key}:${i.value}`)).toEqual(['year:2024']);
  });

  it('places the chosen suggestion over the word being typed', () => {
    const s = suggest('walk in:li rain', 10, data)!;
    expect(applySuggestion('walk in:li rain', s, s.items[0])).toEqual({ query: 'walk in:lisbon rain', caret: 15 });
    const key = suggest('walk sc', 7, data)!;
    expect(applySuggestion('walk sc', key, key.items[0])).toEqual({ query: 'walk score:', caret: 11 });
  });
});

describe('editing the query', () => {
  it('appends keys and replaces the sort', () => {
    expect(appendKey('walk  ', 'in')).toBe('walk in:');
    expect(appendKey('', 'score')).toBe('score:');
    expect(withSort('walk sort:best in:home', 'longest')).toBe('walk in:home sort:longest');
    expect(withSort('walk sort:best', null)).toBe('walk');
  });
});
