/**
 * Filters and sorting typed into the search field, next to the searched text:
 *
 *   coast score:8+ did:morning-run in:lisbon chars:>2k year:2023 sort:longest
 *
 * A word with a known key (`score:`, `did:`…) is a filter, anything else is
 * part of the phrase searched for (see `search.ts`). Every filter must hold,
 * and a key given twice keeps the last value (dates narrow down instead).
 * Pure and DOM-free: the query is the whole state, so the UI only edits text.
 *
 * Keys and values are English in every language (like code), so a query
 * means the same thing whatever the app speaks; suggestions explain them in
 * the user's language.
 */
import { dateKey } from './date';
import { foldSearchText, queryTerms } from './highlight';
import { search } from './search';
import { countChars, countWords } from './text-count';
import { scoreOn } from './tracker';
import type { DiaryEntry, Habit, Tracker } from './types';

export const SORTS = ['newest', 'oldest', 'longest', 'shortest', 'best', 'worst', 'shuffle'] as const;
export type Sort = (typeof SORTS)[number];

export const FILTER_KEYS = [
  'score', 'did', 'missed', 'unmarked', 'in', 'chars', 'words',
  'year', 'from', 'to', 'month', 'on', 'sort',
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/** How a habit went on a day, as a filter asks for it. */
export type HabitState = 'done' | 'missed' | 'unmarked';

type Range = readonly [number, number];

export interface EntryFilter {
  /** The phrase searched for, without the filter words. */
  text: string;
  /** First and last day (`YYYY-MM-DD`), both included. */
  from?: string;
  to?: string;
  /** Months of any year, 0 = January. */
  months?: ReadonlySet<number>;
  /** Days of the week, 0 = Sunday. */
  weekdays?: ReadonlySet<number>;
  /** Today's day and month, in any year. */
  onThisDay?: boolean;
  chars?: Range;
  words?: Range;
  /** On the tracker's current scale, or days without a score. */
  score?: Range | 'none';
  /** Habit id → how it went that day. */
  habits: ReadonlyMap<string, HabitState>;
  /** Location slugs (see {@link slugify}); `''` is an entry without one. */
  places?: ReadonlySet<string>;
  sort?: Sort;
}

/**
 * One word of the query: plain text, a filter, a filter still waiting for its
 * value (`score:`), or a filter whose value isn't understood.
 */
export interface QueryToken {
  start: number;
  end: number;
  kind: 'text' | 'filter' | 'pending' | 'invalid';
  key?: FilterKey;
}

export interface ParsedQuery {
  filter: EntryFilter;
  tokens: QueryToken[];
}

/** What the query is read against: habits by name, and the score scale. */
export interface QueryContext {
  habits: readonly Habit[];
  scoreScale: number;
}

const KEY_SET = new Set<string>(FILTER_KEYS);
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const FILTER_WORD = /^([a-z]+):(.*)$/i;

/** A name as a filter value: folded, accents stripped, words joined by `-`. */
export function slugify(text: string): string {
  return foldSearchText(text)
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

// --- parsing ------------------------------------------------------------------

/** `12`, `1.5k` or `2k` as a number; NaN otherwise. */
function amount(text: string): number {
  const m = /^(\d+(?:[.,]\d+)?)(k?)$/i.exec(text);
  return m ? Math.round(parseFloat(m[1].replace(',', '.')) * (m[2] ? 1000 : 1)) : NaN;
}

/** `n`, `n+`, `n-`, `>n`, `>=n`, `<n`, `<=n` or `n-m` as an inclusive range. */
function parseRange(text: string, read: (s: string) => number): Range | null {
  const one = (s: string) => {
    const n = read(s);
    return Number.isNaN(n) ? null : n;
  };
  let m: RegExpExecArray | null;
  if ((m = /^(>=?|<=?)(.+)$/.exec(text))) {
    const n = one(m[2]);
    if (n === null) return null;
    const strict = m[1].length === 1;
    return m[1][0] === '>' ? [strict ? n + 1 : n, Infinity] : [-Infinity, strict ? n - 1 : n];
  }
  if ((m = /^(.+)([+-])$/.exec(text))) {
    const n = one(m[1]);
    if (n === null) return null;
    return m[2] === '+' ? [n, Infinity] : [-Infinity, n];
  }
  if ((m = /^([^-]+)-([^-]+)$/.exec(text))) {
    const a = one(m[1]);
    const b = one(m[2]);
    return a === null || b === null ? null : [Math.min(a, b), Math.max(a, b)];
  }
  const n = one(text);
  return n === null ? null : [n, n];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `2024`, `2024-03` or `2024-03-09` as the first (or last) day it covers. */
function parseDay(text: string, last: boolean): string | null {
  const m = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const year = Number(m[1]);
  const month = m[2] ? Number(m[2]) : last ? 12 : 1;
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(year, month, 0).getDate();
  const day = m[3] ? Number(m[3]) : last ? lastDay : 1;
  if (day < 1 || day > lastDay) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Index of `text` among `names` by its first three letters, or as a 1-based number. */
function nameIndex(text: string, names: readonly string[], numbered: boolean): number {
  if (numbered && /^\d{1,2}$/.test(text)) {
    const n = Number(text) - 1;
    return n >= 0 && n < names.length ? n : -1;
  }
  return text.length >= 3 ? names.indexOf(text.slice(0, 3)) : -1;
}

type Draft = {
  -readonly [K in keyof EntryFilter]: EntryFilter[K];
} & { habits: Map<string, HabitState> };

const later = (a: string | undefined, b: string) => (a && a > b ? a : b);
const earlier = (a: string | undefined, b: string) => (a && a < b ? a : b);

/** Apply `key:value` to `f`; false when the value isn't understood. */
function applyFilter(f: Draft, key: FilterKey, raw: string, ctx: QueryContext): boolean {
  const value = raw.toLowerCase();
  switch (key) {
    case 'score': {
      if (value === 'none') return ((f.score = 'none'), true);
      if (value === 'any') return ((f.score = [1, ctx.scoreScale]), true);
      const r = parseRange(value, amount);
      if (!r) return false;
      const lo = Math.max(1, r[0]);
      const hi = Math.min(ctx.scoreScale, r[1]);
      if (lo > hi) return false;
      f.score = [lo, hi];
      return true;
    }
    case 'did':
    case 'missed':
    case 'unmarked': {
      const habit = ctx.habits.find((h) => slugify(h.name) === slugify(value));
      if (!habit) return false;
      f.habits.set(habit.id, key === 'did' ? 'done' : key);
      return true;
    }
    case 'in': {
      const places = new Set<string>();
      for (const v of value.split(',')) {
        const place = v === 'none' ? '' : slugify(v);
        if (!place && v !== 'none') return false;
        places.add(place);
      }
      f.places = places;
      return true;
    }
    case 'chars':
    case 'words': {
      const r = parseRange(value, amount);
      if (!r) return false;
      f[key] = [Math.max(0, r[0]), r[1]];
      return true;
    }
    case 'year': {
      const r = parseRange(value, (s) => (/^\d{4}$/.test(s) ? Number(s) : NaN));
      if (!r || !Number.isFinite(r[0]) || !Number.isFinite(r[1])) return false;
      f.from = later(f.from, `${r[0]}-01-01`);
      f.to = earlier(f.to, `${r[1]}-12-31`);
      return true;
    }
    case 'from':
    case 'to': {
      const day = parseDay(value, key === 'to');
      if (!day) return false;
      if (key === 'from') f.from = later(f.from, day);
      else f.to = earlier(f.to, day);
      return true;
    }
    case 'month': {
      const months = value.split(',').map((v) => nameIndex(v, MONTH_NAMES, true));
      if (months.some((m) => m < 0)) return false;
      f.months = new Set(months);
      return true;
    }
    case 'on': {
      const days = new Set<number>();
      let onThisDay = false;
      for (const v of value.split(',')) {
        if (v === 'thisday') onThisDay = true;
        else if (v === 'weekend') [0, 6].forEach((d) => days.add(d));
        else if (v === 'weekdays') [1, 2, 3, 4, 5].forEach((d) => days.add(d));
        else {
          const d = nameIndex(v, WEEKDAY_NAMES, false);
          if (d < 0) return false;
          days.add(d);
        }
      }
      if (onThisDay) f.onThisDay = true;
      if (days.size) f.weekdays = days;
      return true;
    }
    case 'sort': {
      if (!(SORTS as readonly string[]).includes(value)) return false;
      f.sort = value as Sort;
      return true;
    }
  }
}

/** Words of `query` with where they start and end. */
function words(query: string): { start: number; end: number; text: string }[] {
  return [...query.matchAll(/\S+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));
}

/** Read the filters out of a query; the rest of it is the searched phrase. */
export function parseQuery(query: string, ctx: QueryContext): ParsedQuery {
  const filter: Draft = { text: '', habits: new Map() };
  const text: string[] = [];
  const tokens = words(query).map(({ start, end, text: word }): QueryToken => {
    const m = FILTER_WORD.exec(word);
    const key = m?.[1].toLowerCase();
    if (!m || !key || !KEY_SET.has(key)) {
      text.push(word);
      return { start, end, kind: 'text' };
    }
    const k = key as FilterKey;
    if (!m[2]) return { start, end, kind: 'pending', key: k };
    return { start, end, kind: applyFilter(filter, k, m[2], ctx) ? 'filter' : 'invalid', key: k };
  });
  filter.text = text.join(' ');
  return { filter, tokens };
}

/** Whether the filter narrows anything beyond the searched text. */
export function hasFilters(f: EntryFilter): boolean {
  return !!(
    f.from || f.to || f.months || f.weekdays || f.onThisDay || f.chars || f.words ||
    f.score || f.places || f.habits.size
  );
}

// --- matching -----------------------------------------------------------------

/** What filters and sorts read from an entry, kept per entry like search haystacks. */
interface Facts {
  key: string;
  chars: number;
  words: number;
  place: string;
}

let facts = new WeakMap<DiaryEntry, Facts>();

function factsOf(entry: DiaryEntry): Facts {
  let f = facts.get(entry);
  if (!f) {
    f = {
      key: dateKey(entry.date),
      chars: countChars(entry.content),
      words: countWords(entry.content),
      place: slugify(entry.location ?? ''),
    };
    facts.set(entry, f);
  }
  return f;
}

/** Forget what was read from entries, e.g. when the diary locks. */
export function resetFilters(): void {
  facts = new WeakMap();
}

/** What entries are matched against besides themselves. */
export interface MatchContext {
  tracker: Tracker;
  today: Date;
}

/** The entry's day score on the tracker's current scale, rounded. */
export function entryScore(entry: DiaryEntry, tracker: Tracker): number | undefined {
  const score = tracker.days.get(factsOf(entry).key)?.score;
  return score ? Math.round(scoreOn(score, tracker.scoreScale)) : undefined;
}

/** Length of the entry as the reader shows it. */
export function entryLength(entry: DiaryEntry): { chars: number; words: number } {
  const { chars, words } = factsOf(entry);
  return { chars, words };
}

const within = (n: number, r: Range) => n >= r[0] && n <= r[1];

export function matchesFilter(entry: DiaryEntry, f: EntryFilter, ctx: MatchContext): boolean {
  const e = factsOf(entry);
  if (f.from && e.key < f.from) return false;
  if (f.to && e.key > f.to) return false;
  if (f.months && !f.months.has(entry.date.getMonth())) return false;
  if (f.weekdays && !f.weekdays.has(entry.date.getDay())) return false;
  if (f.onThisDay && (entry.date.getMonth() !== ctx.today.getMonth() || entry.date.getDate() !== ctx.today.getDate())) {
    return false;
  }
  if (f.chars && !within(e.chars, f.chars)) return false;
  if (f.words && !within(e.words, f.words)) return false;
  if (f.places && !f.places.has(e.place)) return false;
  const day = ctx.tracker.days.get(e.key);
  if (f.score) {
    const score = day?.score ? Math.round(scoreOn(day.score, ctx.tracker.scoreScale)) : undefined;
    if (f.score === 'none' ? score !== undefined : score === undefined || !within(score, f.score)) return false;
  }
  for (const [id, state] of f.habits) {
    if ((day?.marks[id] ?? 'unmarked') !== (state === 'done' ? 'done' : state)) return false;
  }
  return true;
}

// --- sorting ------------------------------------------------------------------

/** FNV-1a, so a shuffle is stable for one seed and different for the next. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Sort `entries` in place. Ties keep their order; days without a score go last. */
export function sortEntries(entries: DiaryEntry[], sort: Sort, tracker: Tracker, seed = 0): DiaryEntry[] {
  const time = (e: DiaryEntry) => e.date.getTime();
  const scored = (e: DiaryEntry, missing: number) => entryScore(e, tracker) ?? missing;
  switch (sort) {
    case 'newest':
      return entries.sort((a, b) => time(b) - time(a));
    case 'oldest':
      return entries.sort((a, b) => time(a) - time(b));
    case 'longest':
      return entries.sort((a, b) => factsOf(b).chars - factsOf(a).chars);
    case 'shortest':
      return entries.sort((a, b) => factsOf(a).chars - factsOf(b).chars);
    case 'best':
      return entries.sort((a, b) => scored(b, -Infinity) - scored(a, -Infinity) || time(b) - time(a));
    case 'worst':
      return entries.sort((a, b) => scored(a, Infinity) - scored(b, Infinity) || time(b) - time(a));
    case 'shuffle': {
      const keys = new Map(entries.map((e) => [e, hash(`${seed}:${e.uid}`)]));
      return entries.sort((a, b) => keys.get(a)! - keys.get(b)!);
    }
  }
}

/**
 * The entries a parsed query lists, in its order (`fallback` unless it names
 * one). Text too short to search is ignored once there are filters, so
 * `did:run a` doesn't come up empty while the phrase is still being typed.
 */
export function runQuery(
  entries: readonly DiaryEntry[],
  { filter }: ParsedQuery,
  ctx: MatchContext,
  fallback: Sort,
  seed = 0,
): DiaryEntry[] {
  const filtered = hasFilters(filter);
  const searching = queryTerms(filter.text).length > 0;
  if (!searching && !filtered) return [];
  const pool = searching ? search(entries, filter.text).map((hit) => hit.entry) : [...entries];
  const list = filtered ? pool.filter((entry) => matchesFilter(entry, filter, ctx)) : pool;
  return sortEntries(list, filter.sort ?? fallback, ctx.tracker, seed);
}

// --- editing the query ----------------------------------------------------------

/** What a suggestion stands for, for the UI to describe in its own language. */
export type SuggestionMeaning =
  | { kind: 'key' }
  | { kind: 'hint'; hint: SuggestionHint }
  | { kind: 'habit'; name: string; state: HabitState }
  | { kind: 'place'; name: string }
  | { kind: 'month'; month: number }
  | { kind: 'weekday'; day: number }
  | { kind: 'year'; year: number }
  | { kind: 'sort'; sort: Sort };

export type SuggestionHint =
  | 'scoreTop' | 'scoreGood' | 'scoreMid' | 'scoreLow' | 'scoreNone'
  | 'long' | 'medium' | 'short' | 'noPlace' | 'onThisDay' | 'weekend' | 'weekdays';

export interface Suggestion {
  key: FilterKey;
  /** Empty for a key alone (`score:`), still waiting for its value. */
  value: string;
  meaning: SuggestionMeaning;
}

export interface Suggestions {
  /** The part of the query a suggestion replaces. */
  from: number;
  to: number;
  items: Suggestion[];
  /** The caret is inside a filter, so completing it comes before the results. */
  completing: boolean;
}

/** What suggestions are drawn from: the diary's habits, places and years. */
export interface SuggestionData {
  habits: readonly Habit[];
  /** Most used first. */
  places: readonly { slug: string; name: string }[];
  /** Newest first. */
  years: readonly number[];
  scoreScale: number;
}

const VALUE_LIMIT = 8;
const INLINE_LIMIT = 4;

/** The values offered for `key`, best first. */
function valuesFor(key: FilterKey, data: SuggestionData): Suggestion[] {
  const s = (value: string, meaning: SuggestionMeaning): Suggestion => ({ key, value, meaning });
  const hint = (value: string, h: SuggestionHint) => s(value, { kind: 'hint', hint: h });
  switch (key) {
    case 'score': {
      const scale = data.scoreScale;
      const good = Math.round(scale * 0.8);
      const low = Math.max(1, Math.round(scale * 0.4));
      const mid = good - 1 > low + 1 ? `${low + 1}-${good - 1}` : String(low + 1);
      return [
        hint(String(scale), 'scoreTop'),
        hint(`${good}+`, 'scoreGood'),
        hint(mid, 'scoreMid'),
        hint(`${low}-`, 'scoreLow'),
        hint('none', 'scoreNone'),
      ];
    }
    case 'did':
    case 'missed':
    case 'unmarked': {
      const state: HabitState = key === 'did' ? 'done' : key;
      const ordered = [...data.habits.filter((h) => !h.archived), ...data.habits.filter((h) => h.archived)];
      return ordered.map((h) => s(slugify(h.name), { kind: 'habit', name: h.name, state }));
    }
    case 'in':
      return [...data.places.map((p) => s(p.slug, { kind: 'place', name: p.name })), hint('none', 'noPlace')];
    case 'chars':
      return [hint('>3k', 'long'), hint('1k-3k', 'medium'), hint('<300', 'short')];
    case 'words':
      return [hint('>500', 'long'), hint('150-500', 'medium'), hint('<50', 'short')];
    case 'year':
    case 'from':
    case 'to':
      return data.years.map((y) => s(String(y), { kind: 'year', year: y }));
    case 'month':
      return MONTH_NAMES.map((m, i) => s(m, { kind: 'month', month: i }));
    case 'on':
      return [
        hint('thisday', 'onThisDay'),
        hint('weekend', 'weekend'),
        hint('weekdays', 'weekdays'),
        ...[1, 2, 3, 4, 5, 6, 0].map((d) => s(WEEKDAY_NAMES[d], { kind: 'weekday', day: d })),
      ];
    case 'sort':
      return SORTS.map((sort) => s(sort, { kind: 'sort', sort }));
  }
}

/** The name a value suggestion can also be found by, folded. */
function valueName(s: Suggestion): string {
  const m = s.meaning;
  return m.kind === 'habit' || m.kind === 'place' ? slugify(m.name) : '';
}

/**
 * What to offer for the word at `caret`: every key in an empty field, the
 * values of a key being typed (`in:li`), or, for a plain word, the keys and
 * values it could start (`gym` → `did:gym`) without getting in the way of
 * searching for it.
 */
export function suggest(query: string, caret: number, data: SuggestionData): Suggestions | null {
  let from = caret;
  while (from > 0 && !/\s/.test(query[from - 1])) from--;
  let to = caret;
  while (to < query.length && !/\s/.test(query[to])) to++;
  const typed = query.slice(from, caret).toLowerCase();

  if (!query.trim()) {
    return { from, to, completing: true, items: FILTER_KEYS.map((key) => ({ key, value: '', meaning: { kind: 'key' } })) };
  }
  const m = FILTER_WORD.exec(typed);
  if (m && KEY_SET.has(m[1])) {
    const key = m[1] as FilterKey;
    const part = slugify(m[2]);
    const items = valuesFor(key, data)
      .filter((s) => s.value.startsWith(m[2]) || (part && valueName(s).startsWith(part)))
      .slice(0, VALUE_LIMIT);
    // A complete value with nothing longer to offer needs no list.
    if (items.length === 1 && items[0].value === m[2]) return null;
    return items.length ? { from, to, completing: true, items } : null;
  }
  if (!typed || typed.includes(':')) return null;

  const items: Suggestion[] = FILTER_KEYS.filter((key) => key.startsWith(typed)).map((key) => ({
    key, value: '', meaning: { kind: 'key' as const },
  }));
  const part = slugify(typed);
  if (part.length >= 2) {
    for (const key of ['did', 'in'] as const) {
      for (const s of valuesFor(key, data)) if (valueName(s).startsWith(part)) items.push(s);
    }
    if (/^\d{4}$/.test(typed) && data.years.includes(Number(typed))) {
      items.push({ key: 'year', value: typed, meaning: { kind: 'year', year: Number(typed) } });
    }
  }
  return items.length ? { from, to, completing: false, items: items.slice(0, INLINE_LIMIT) } : null;
}

/** The query with `s` in place of the word it completes, and where the caret goes. */
export function applySuggestion(query: string, { from, to }: Suggestions, s: Suggestion): { query: string; caret: number } {
  const word = s.value ? `${s.key}:${s.value} ` : `${s.key}:`;
  const rest = s.value ? query.slice(to).replace(/^\s+/, '') : query.slice(to);
  return { query: query.slice(0, from) + word + rest, caret: from + word.length };
}

/** The query with `key:` added at its end, ready for a value. */
export function appendKey(query: string, key: FilterKey): string {
  const trimmed = query.trimEnd();
  return `${trimmed ? `${trimmed} ` : ''}${key}:`;
}

/** The query ordered by `sort`, or by the default when it is null. */
export function withSort(query: string, sort: Sort | null): string {
  const rest = words(query)
    .map((w) => w.text)
    .filter((w) => FILTER_WORD.exec(w)?.[1].toLowerCase() !== 'sort')
    .join(' ');
  if (!sort) return rest;
  return `${rest ? `${rest} ` : ''}sort:${sort}`;
}

/** The places written in `entries`, most used first, for suggestions. */
export function placesOf(entries: readonly DiaryEntry[], limit = 12): { slug: string; name: string }[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const e of entries) {
    const name = e.location?.trim();
    if (!name) continue;
    const slug = factsOf(e).place;
    if (!slug) continue;
    const seen = counts.get(slug);
    if (seen) seen.count++;
    else counts.set(slug, { name, count: 1 });
  }
  return [...counts]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limit)
    .map(([slug, { name }]) => ({ slug, name }));
}
