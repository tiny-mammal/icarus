/**
 * Diary statistics: pure aggregation over committed entries, shared by the
 * statistics modal. Deliberately free of Svelte and DOM concerns so the maths
 * can be unit-tested and the modal only has to worry about presentation.
 */
import type { DiaryEntry, Tracker } from './types';
import {
  addDays,
  addMonths,
  dateKey,
  daysBetween,
  keyToDate,
  rangeLabel,
  startOfDay,
  startOfMonth,
  type DateFormat,
} from './date';
import { t } from './i18n/index.svelte';
import { isInvalidDate } from './ical';
import { computePatterns, type PatternDimension, type PatternOptions, type Patterns } from './patterns';
import { countText } from './text-count';
import { EMPTY_TIMELINE, buildTimeline, type DayTotal, type Timeline } from './timeline';
import type { StreakHistory } from './tracker';

/** The fixed time windows the statistics modal offers. */
export type StatsPreset = '30d' | '12m' | 'year' | 'all';

/** A window the user picked by hand: local `YYYY-MM-DD` keys, both inclusive. */
export interface CustomRange {
  start: string;
  end: string;
}

/** The time window the statistics cover. */
export type StatsPeriod = StatsPreset | CustomRange;

export interface StatsPresetOption {
  value: StatsPreset;
  label: string;
}

/** Preset choices, in the order they appear in the selector. */
export function statsPresets(): StatsPresetOption[] {
  const { periods } = t.stats;
  return [
    { value: '30d', label: periods.last30Days },
    { value: '12m', label: periods.lastYear },
    { value: 'year', label: periods.thisYear },
    { value: 'all', label: periods.allTime },
  ];
}

/** Aggregated characters for one calendar day. */
export interface DayStat {
  /** Local `YYYY-MM-DD`. */
  key: string;
  date: Date;
  chars: number;
  entries: number;
}

export interface DiaryStats {
  period: StatsPeriod;
  /** The days the period covers; null when there is nothing to cover. */
  range: StatsRange | null;
  totalEntries: number;
  totalChars: number;
  totalWords: number;
  /** Days in the period with at least one entry. */
  daysWritten: number;
  /**
   * Days in the period that could hold writing: from the first entry ever (or
   * the period's start, if later) to today (or its end, if earlier).
   */
  writableDays: number;
  /** Days written in a row, over the whole diary: the run up to today and the longest. */
  streak: StreakHistory;
  /** Mean characters per entry in the period (0 when there are none). */
  averageChars: number;
  /** Day with the most characters in the period (null when there are none). */
  bestDay: DayStat | null;
  /** Up to ten days with the most characters, descending. */
  ranking: DayStat[];
  /** Characters-per-day series for the chart (no bins when nothing to chart). */
  timeline: Timeline;
  /** Characters and entries of every day written, in the period or not. */
  days: ReadonlyMap<string, DayTotal>;
  /** The first day ever written (`YYYY-MM-DD`), or null. */
  firstWritten: string | null;
}

const MAX_RANKING = 10;
/**
 * How far from today a date may sit and still count in an all-time view, in
 * years. Corrupt dates (a far-future VEVENT, a stray year-0300 entry) are
 * skipped so they cannot balloon the chart or crowd out the real diary, while
 * every entry within the window survives however extreme its neighbour is.
 */
const MAX_YEARS_FROM_TODAY = 200;

/**
 * Characters that count towards the statistics: the visible body of an entry,
 * counted like the editor's counter. Titles and locations are ignored so the
 * metric tracks actual writing volume.
 */
export function entryChars(entry: DiaryEntry): number {
  return entryCounts(entry).chars;
}

/** Characters and words of an entry's body, counted like the editor's counter. */
export function entryCounts(entry: DiaryEntry): { chars: number; words: number } {
  const hit = countCache.get(entry);
  if (hit?.content === entry.content) return hit;
  const counts = { content: entry.content, ...countText(entry.content) };
  countCache.set(entry, counts);
  return counts;
}

// Counting means stripping Markdown, too slow to redo over a many-year diary
// every time the period changes. Keyed by entry, checked against its content
// so an edit made in place still recounts.
const countCache = new WeakMap<DiaryEntry, { content: string; chars: number; words: number }>();

export function isCustomRange(period: StatsPeriod): period is CustomRange {
  return typeof period === 'object';
}

/** Readable name of a period, e.g. "Last 30 days" or "3 Mar – 14 Apr 2025". */
export function periodLabel(period: StatsPeriod, format: DateFormat = 'auto'): string {
  if (isCustomRange(period)) {
    return rangeLabel(keyToDate(period.start), keyToDate(period.end), format);
  }
  return statsPresets().find((p) => p.value === period)?.label ?? '';
}

/** Inclusive day range a period covers. */
export interface StatsRange {
  start: Date;
  end: Date;
}

/** Every day something happened in the diary: entries and tracked days. */
export function diaryDates(entries: readonly DiaryEntry[], tracker: Tracker): Date[] {
  return [...entries.map((entry) => entry.date), ...[...tracker.days.keys()].map(keyToDate)];
}

/**
 * The days `period` covers, or null when there is nothing to cover (all time
 * over a diary without real dates). `dates` are the days with something in
 * them, which all time stretches over. Custom ranges are taken as given,
 * either way round.
 */
export function periodRange(
  period: StatsPeriod,
  dates: Iterable<Date>,
  now: Date = new Date(),
): StatsRange | null {
  if (isCustomRange(period)) {
    const [start, end] = [period.start, period.end].sort().map(keyToDate);
    return { start, end };
  }
  const today = startOfDay(now);
  if (period === '30d') {
    return {
      start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29),
      end: today,
    };
  }
  if (period === '12m') {
    return { start: addMonths(startOfMonth(today), -11), end: today };
  }
  if (period === 'year') {
    return { start: new Date(today.getFullYear(), 0, 1), end: today };
  }

  // All time: from the first day to the latest (or today, whichever is
  // later). Entries with an unparseable DTSTART carry the year-9999
  // sentinel, and a corrupt far-off date (a stray 3000 or 0300 VEVENT) must
  // not stretch the chart across centuries — both are skipped, so real
  // dates around today always survive. Without any real date there is
  // nothing to chart.
  let first: Date | null = null;
  let last: Date | null = null;
  for (const date of dates) {
    if (!isChartable(date, now)) continue;
    if (first === null || date < first) first = date;
    if (last === null || date > last) last = date;
  }
  if (first === null || last === null) return null;
  return { start: startOfDay(first), end: last > today ? startOfDay(last) : today };
}

/** A real date within the window statistics consider at all. */
export function isChartable(date: Date, now: Date): boolean {
  if (isInvalidDate(date)) return false;
  return Math.abs(date.getFullYear() - now.getFullYear()) <= MAX_YEARS_FROM_TODAY;
}

/** Aggregate `entries` for the given period. */
export function computeStats(
  entries: readonly DiaryEntry[],
  period: StatsPeriod,
  now: Date = new Date(),
  format: DateFormat = 'auto',
): DiaryStats {
  // Every day with writing, including days outside the range: the chart's
  // moving average looks back past its first bar, and streaks span all time.
  const totals = new Map<string, DayTotal>();
  const days = new Map<string, DayStat>();
  const range = periodRange(period, entries.map((entry) => entry.date), now);
  let totalEntries = 0;
  let totalChars = 0;
  let totalWords = 0;
  for (const entry of entries) {
    // Unparseable dates are placeholders, not days the user wrote on.
    if (!isChartable(entry.date, now)) continue;
    const key = dateKey(entry.date);
    const { chars, words } = entryCounts(entry);

    const sum = totals.get(key);
    if (sum) {
      sum.total += chars;
      sum.count += 1;
    } else {
      totals.set(key, { total: chars, count: 1 });
    }

    const day = startOfDay(entry.date);
    if (!range || day < range.start || day > range.end) continue; // outside the period
    totalEntries += 1;
    totalChars += chars;
    totalWords += words;
    const stat = days.get(key);
    if (stat) {
      stat.chars += chars;
      stat.entries += 1;
    } else {
      days.set(key, { key, date: day, chars, entries: 1 });
    }
  }

  const ranking = [...days.values()]
    .sort((a, b) => b.chars - a.chars || (a.key < b.key ? 1 : -1))
    .slice(0, MAX_RANKING);
  const written = [...totals.keys()].sort();
  const firstWritten = written[0] ?? null;

  return {
    period,
    range,
    totalEntries,
    totalChars,
    totalWords,
    daysWritten: days.size,
    writableDays: range && firstWritten ? writableSpan(range, keyToDate(firstWritten), now) : 0,
    streak: dayStreaks(written, dateKey(now)),
    averageChars: totalEntries > 0 ? totalChars / totalEntries : 0,
    bestDay: ranking[0] && ranking[0].chars > 0 ? ranking[0] : null,
    ranking,
    timeline: range ? buildTimeline(totals, range.start, range.end, format) : EMPTY_TIMELINE,
    days: totals,
    firstWritten,
  };
}

/** Days of `range` from `first` (if later than its start) to today (if earlier than its end). */
function writableSpan(range: StatsRange, first: Date, now: Date): number {
  const from = first > range.start ? first : range.start;
  const today = startOfDay(now);
  const to = today < range.end ? today : range.end;
  return Math.max(0, daysBetween(from, to) + 1);
}

/**
 * Runs of consecutive days in `keys` (sorted `YYYY-MM-DD`): the longest, and
 * the one up to today. A run that reached yesterday still stands, since
 * today can still be written.
 */
export function dayStreaks(keys: readonly string[], todayKey: string): StreakHistory {
  let best: StreakHistory['best'] = null;
  let run = 0;
  let start = '';
  let last = '';
  for (const key of keys) {
    if (key > todayKey) break;
    if (last && dateKey(addDays(keyToDate(last), 1)) === key) run++;
    else {
      run = 1;
      start = key;
    }
    last = key;
    if (run > (best?.length ?? 0)) best = { length: run, start, end: key };
  }
  const yesterday = dateKey(addDays(keyToDate(todayKey), -1));
  return { current: last === todayKey || last === yesterday ? run : 0, best };
}

/** Characters per day across the period, grouped by weekday, month, season or year. */
export function writingPatterns(
  stats: DiaryStats,
  dimension: PatternDimension,
  options: PatternOptions,
  now: Date = new Date(),
): Patterns | null {
  const { range, firstWritten } = stats;
  if (!range || !firstWritten) return null;
  const today = dateKey(now);
  return computePatterns(range, dimension, options, 'rate', (key) =>
    key < firstWritten || key > today ? null : (stats.days.get(key) ?? { total: 0, count: 0 }),
  );
}
