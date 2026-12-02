/**
 * Patterns: how a measure (characters written, the day's score, a habit done)
 * goes on average by weekday, month, season or year, over a period. Shared by
 * the writing and tracking statistics, which only supply what each day holds.
 * Pure and DOM-free so it can be unit-tested.
 */
import { addDays, dateKey, monthShortLabels, weekdayLabels, type WeekStart } from './date';
import { dateFormat, t } from './i18n/index.svelte';
import type { DayTotal, TimelineMeasure } from './timeline';

/** What the days are grouped by. */
export type PatternDimension = 'weekday' | 'month' | 'season' | 'year';

export const PATTERN_DIMENSIONS: readonly PatternDimension[] = ['weekday', 'month', 'season', 'year'];

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];

export interface PatternOptions {
  /** The weekday the week starts on, so weekdays read in the calendar's order. */
  weekStart: WeekStart;
  /** Seasons fall six months apart south of the equator. */
  southern: boolean;
}

export interface PatternBucket {
  /** Short axis label, e.g. "Mon", "Mar", "Summer", "2024". */
  label: string;
  /** Full name, e.g. "Monday", "March". */
  fullLabel: string;
  /** Sum of the day values. */
  total: number;
  /** Sum of the day counts (entries, scores, marks). */
  count: number;
  /** Days counted. */
  days: number;
  /** Days counted that hold something (`count > 0`). */
  active: number;
  /** `total / days` for a rate, `total / count` for a mean; null with nothing to divide by. */
  value: number | null;
}

export interface Patterns {
  dimension: PatternDimension;
  buckets: PatternBucket[];
  /** The value over every day counted, whatever its bucket. */
  overall: number | null;
  /** The buckets with the highest and lowest value, when they differ. */
  peak: PatternBucket | null;
  low: PatternBucket | null;
}

/** Meteorological season of a month (0–11): spring is March to May up north. */
export function seasonOf(month: number, southern: boolean): Season {
  const shifted = (month + (southern ? 6 : 0)) % 12;
  return SEASONS[(Math.floor(((shifted + 12 - 2) % 12) / 3))];
}

// Southern-hemisphere zones without daylight saving, which the offsets can't tell apart.
const SOUTHERN_ZONES =
  /^(Australia|Antarctica)\/|^America\/(Argentina|Buenos_Aires|Sao_Paulo|Montevideo|Asuncion|Santiago|Lima|La_Paz|Recife|Bahia|Fortaleza|Maceio|Belem|Cuiaba|Campo_Grande|Porto_Velho)|^Africa\/(Johannesburg|Maputo|Harare|Lusaka|Gaborone|Windhoek|Maseru|Mbabane|Blantyre|Lubumbashi|Luanda)|^Indian\/(Antananarivo|Mauritius|Reunion)|^Pacific\/(Auckland|Chatham|Fiji|Tongatapu|Noumea|Efate)/;

/**
 * Whether the user lives south of the equator: daylight saving in January
 * says so; otherwise the time zone's name does.
 */
export function isSouthern(timeZone: string, januaryOffset: number, julyOffset: number): boolean {
  // `getTimezoneOffset()` is minutes behind UTC: smaller means clocks forward.
  if (januaryOffset !== julyOffset) return januaryOffset < julyOffset;
  return SOUTHERN_ZONES.test(timeZone);
}

/** {@link isSouthern} for this device. */
export function deviceIsSouthern(now: Date = new Date()): boolean {
  const year = now.getFullYear();
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    // No time zone to go by: the northern hemisphere, where most people live.
  }
  return isSouthern(zone, new Date(year, 0, 1).getTimezoneOffset(), new Date(year, 6, 1).getTimezoneOffset());
}

/** Whether a dimension has enough buckets in `range` to compare. */
export function dimensionFits(dimension: PatternDimension, range: { start: Date; end: Date }): boolean {
  return dimension !== 'year' || range.end.getFullYear() > range.start.getFullYear();
}

/** `dimension`, or by month when the range is too short for it. */
export function fitDimension(dimension: PatternDimension, range: { start: Date; end: Date } | null): PatternDimension {
  return range && !dimensionFits(dimension, range) ? 'month' : dimension;
}

function emptyBucket(label: string, fullLabel: string): PatternBucket {
  return { label, fullLabel, total: 0, count: 0, days: 0, active: 0, value: null };
}

function weekdayLongLabels(weekStart: WeekStart): string[] {
  const long = dateFormat({ weekday: 'long' });
  // 1 Jan 2023 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => long.format(new Date(2023, 0, 1 + ((weekStart + i) % 7))));
}

function monthLongLabels(): string[] {
  const long = dateFormat({ month: 'long' });
  return Array.from({ length: 12 }, (_, m) => long.format(new Date(2023, m, 1)));
}

/** The buckets of a dimension, in reading order, and which one a day falls in. */
function bucketsFor(
  dimension: PatternDimension,
  range: { start: Date; end: Date },
  { weekStart, southern }: PatternOptions,
): { buckets: PatternBucket[]; indexOf: (day: Date) => number } {
  if (dimension === 'weekday') {
    const short = weekdayLabels(weekStart);
    const long = weekdayLongLabels(weekStart);
    return {
      buckets: short.map((label, i) => emptyBucket(label, long[i])),
      indexOf: (day) => (day.getDay() - weekStart + 7) % 7,
    };
  }
  if (dimension === 'month') {
    const long = monthLongLabels();
    return {
      buckets: monthShortLabels().map((label, i) => emptyBucket(label, long[i])),
      indexOf: (day) => day.getMonth(),
    };
  }
  if (dimension === 'season') {
    return {
      buckets: SEASONS.map((season) => emptyBucket(t.stats.patterns.seasons[season], t.stats.patterns.seasons[season])),
      indexOf: (day) => SEASONS.indexOf(seasonOf(day.getMonth(), southern)),
    };
  }
  const first = range.start.getFullYear();
  const years = range.end.getFullYear() - first + 1;
  // Many years only fit their last two digits under each bar.
  const short = years > 8;
  return {
    buckets: Array.from({ length: years }, (_, i) => {
      const year = String(first + i);
      return emptyBucket(short ? `’${year.slice(2)}` : year, year);
    }),
    indexOf: (day) => day.getFullYear() - first,
  };
}

/**
 * Group every day of `range` into the dimension's buckets. `sample` gives
 * what a day holds, or null for a day that does not count at all (before the
 * first entry, after today, a habit not yet tracked).
 */
export function computePatterns(
  range: { start: Date; end: Date },
  dimension: PatternDimension,
  options: PatternOptions,
  measure: TimelineMeasure,
  sample: (key: string, day: Date) => DayTotal | null,
): Patterns {
  const { buckets, indexOf } = bucketsFor(dimension, range, options);
  const all = emptyBucket('', '');
  for (let day = range.start; day <= range.end; day = addDays(day, 1)) {
    const value = sample(dateKey(day), day);
    if (!value) continue;
    for (const bucket of [buckets[indexOf(day)], all]) {
      bucket.total += value.total;
      bucket.count += value.count;
      bucket.days += 1;
      if (value.count > 0) bucket.active += 1;
    }
  }

  const valueOf = (bucket: PatternBucket) =>
    measure === 'rate'
      ? bucket.days > 0 ? bucket.total / bucket.days : null
      : bucket.count > 0 ? bucket.total / bucket.count : null;
  for (const bucket of buckets) bucket.value = valueOf(bucket);

  let peak: PatternBucket | null = null;
  let low: PatternBucket | null = null;
  for (const bucket of buckets) {
    if (bucket.value === null) continue;
    if (!peak || bucket.value > peak.value!) peak = bucket;
    if (!low || bucket.value < low.value!) low = bucket;
  }
  const flat = peak === low || peak?.value === low?.value;

  return {
    dimension,
    buckets,
    overall: valueOf(all),
    peak: flat ? null : peak,
    low: flat ? null : low,
  };
}
