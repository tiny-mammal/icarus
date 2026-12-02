import { describe, expect, it } from 'vitest';
import { computePatterns, dimensionFits, fitDimension, isSouthern, seasonOf } from '../src/lib/patterns';
import { computeStats, dayStreaks, writingPatterns } from '../src/lib/stats';
import { computeTrackerStats, habitPatterns, scorePatterns } from '../src/lib/tracker-stats';
import { EMPTY_TRACKER, setMark, setScore } from '../src/lib/tracker';
import {
  barUnitsFor,
  buildTimeline,
  chartBarUnit,
  nearestUnit,
  type DayTotal,
} from '../src/lib/timeline';
import { keyToDate } from '../src/lib/date';
import type { DiaryEntry, Tracker } from '../src/lib/types';

const NORTH = { weekStart: 1, southern: false } as const;
const range = (start: string, end: string) => ({ start: keyToDate(start), end: keyToDate(end) });

describe('seasonOf', () => {
  it('follows the meteorological seasons, flipped south of the equator', () => {
    expect([0, 2, 5, 8, 11].map((m) => seasonOf(m, false))).toEqual([
      'winter',
      'spring',
      'summer',
      'autumn',
      'winter',
    ]);
    expect([0, 2, 5, 8].map((m) => seasonOf(m, true))).toEqual(['summer', 'autumn', 'winter', 'spring']);
  });
});

describe('isSouthern', () => {
  it('reads daylight saving first, then the time zone', () => {
    expect(isSouthern('Europe/Madrid', -60, -120)).toBe(false);
    expect(isSouthern('Australia/Sydney', -660, -600)).toBe(true);
    expect(isSouthern('Australia/Brisbane', -600, -600)).toBe(true);
    expect(isSouthern('America/Argentina/Buenos_Aires', 180, 180)).toBe(true);
    expect(isSouthern('Asia/Tokyo', -540, -540)).toBe(false);
  });
});

describe('dimensions', () => {
  it('only groups by year across more than one', () => {
    expect(dimensionFits('year', range('2025-01-01', '2025-12-31'))).toBe(false);
    expect(dimensionFits('year', range('2024-12-31', '2025-01-01'))).toBe(true);
    expect(fitDimension('year', range('2025-01-01', '2025-03-01'))).toBe('month');
    expect(fitDimension('weekday', range('2025-01-01', '2025-03-01'))).toBe('weekday');
  });
});

describe('computePatterns', () => {
  // Mon 2 Jun 2025 → Sun 15 Jun 2025: two of each weekday.
  const june = range('2025-06-02', '2025-06-15');

  it('averages a rate over every day counted, in the week’s order', () => {
    const totals = new Map<string, DayTotal>([
      ['2025-06-02', { total: 100, count: 1 }], // Monday
      ['2025-06-08', { total: 40, count: 2 }], // Sunday
    ]);
    const patterns = computePatterns(june, 'weekday', NORTH, 'rate', (key) => totals.get(key) ?? { total: 0, count: 0 });
    expect(patterns.buckets.map((b) => b.label)[0]).toBe('Mon');
    expect(patterns.buckets[0]).toMatchObject({ total: 100, days: 2, active: 1, value: 50 });
    expect(patterns.buckets[6]).toMatchObject({ total: 40, days: 2, active: 1, value: 20 });
    expect(patterns.buckets[2].value).toBe(0);
    expect(patterns.overall).toBe(10);
    expect(patterns.peak?.fullLabel).toBe('Monday');
    expect(patterns.low?.value).toBe(0);
  });

  it('starts the week on Sunday when asked', () => {
    const patterns = computePatterns(june, 'weekday', { weekStart: 0, southern: false }, 'rate', () => null);
    expect(patterns.buckets[0].label).toBe('Sun');
  });

  it('leaves days that do not count out of a mean, and has no peak when all agree', () => {
    const patterns = computePatterns(june, 'month', NORTH, 'mean', (key) =>
      key === '2025-06-03' ? { total: 7, count: 1 } : null,
    );
    expect(patterns.buckets[5]).toMatchObject({ days: 1, value: 7 });
    expect(patterns.buckets[0].value).toBeNull();
    expect(patterns.peak).toBeNull();
    expect(patterns.low).toBeNull();
  });

  it('has a bar per year, shortened when there are many', () => {
    const few = computePatterns(range('2023-05-01', '2025-02-01'), 'year', NORTH, 'rate', () => null);
    expect(few.buckets.map((b) => b.label)).toEqual(['2023', '2024', '2025']);
    const many = computePatterns(range('2010-01-01', '2025-01-01'), 'year', NORTH, 'rate', () => null);
    expect(many.buckets[0]).toMatchObject({ label: '’10', fullLabel: '2010' });
  });
});

let seq = 0;
const entry = (day: string, content: string): DiaryEntry => ({
  uid: `p-${seq++}`,
  title: 'Entry',
  content,
  date: keyToDate(day),
});

describe('computeStats — consistency', () => {
  const NOW = new Date(2026, 8, 25); // Fri 25 Sep 2026
  const entries = [
    entry('2026-09-20', 'one two three'),
    entry('2026-09-21', 'four'),
    entry('2026-09-22', 'five six'),
    entry('2026-09-24', 'seven'),
  ];

  it('counts words, days written and the days that could have been', () => {
    const stats = computeStats(entries, 'all', NOW);
    expect(stats.totalWords).toBe(7);
    expect(stats.daysWritten).toBe(4);
    expect(stats.writableDays).toBe(6); // 20th to today
  });

  it('keeps a streak that reached yesterday, and the longest', () => {
    const { streak } = computeStats(entries, 'all', NOW);
    expect(streak.current).toBe(1);
    expect(streak.best).toEqual({ length: 3, start: '2026-09-20', end: '2026-09-22' });
    expect(dayStreaks(['2026-09-20', '2026-09-21'], '2026-09-25').current).toBe(0);
  });

  it('averages characters per weekday from the first entry to today', () => {
    const stats = computeStats(entries, 'all', NOW);
    const patterns = writingPatterns(stats, 'weekday', NORTH, NOW)!;
    // Sunday the 20th: 13 characters, the only Sunday counted.
    expect(patterns.buckets[6]).toMatchObject({ total: 13, days: 1, value: 13 });
    // Friday is today, and nothing was written: it still counts.
    expect(patterns.buckets[4]).toMatchObject({ days: 1, active: 0, value: 0 });
  });
});

describe('tracking patterns', () => {
  const NOW = new Date(2026, 8, 25);
  let tracker: Tracker = { ...EMPTY_TRACKER, habits: [{ id: 'run', name: 'Run' }] };
  tracker = setScore(tracker, '2026-09-21', 8); // Monday
  tracker = setScore(tracker, '2026-09-22', 4); // Tuesday
  tracker = setMark(tracker, '2026-09-21', 'run', 'done');
  tracker = setMark(tracker, '2026-09-23', 'run', 'missed');

  it('averages the score on the days scored', () => {
    const stats = computeTrackerStats(tracker, 'all', NOW);
    const patterns = scorePatterns(tracker, stats.range!, 'weekday', NORTH);
    expect(patterns.buckets[0].value).toBe(8);
    expect(patterns.buckets[1].value).toBe(4);
    expect(patterns.buckets[2].value).toBeNull();
    expect(patterns.overall).toBe(6);
  });

  it('rates a habit on its marked days, or every day once unmarked days end streaks', () => {
    const stats = computeTrackerStats(tracker, 'all', NOW);
    const run = stats.habits[0];
    const paused = habitPatterns(tracker, run, stats.range!, 'weekday', NORTH, NOW);
    expect(paused.overall).toBe(0.5);
    expect(paused.buckets[1].value).toBeNull(); // Tuesday unmarked

    const ending = { ...tracker, unmarkedDays: 'end' as const };
    const strict = habitPatterns(ending, run, stats.range!, 'weekday', NORTH, NOW);
    expect(strict.buckets[1].value).toBe(0);
    expect(strict.buckets[4].value).toBeNull(); // today can still be marked
  });
});

describe('bar sizes', () => {
  it('offers the sizes that suit the range', () => {
    expect(barUnitsFor(keyToDate('2026-09-01'), keyToDate('2026-09-30'))).toEqual(['day', 'week']);
    expect(barUnitsFor(keyToDate('2026-01-01'), keyToDate('2026-09-30'))).toEqual(['week', 'month']);
    expect(barUnitsFor(keyToDate('2020-01-01'), keyToDate('2026-09-30'))).toEqual(['month', 'year']);
  });

  it('falls back to the nearest size, the coarser on a tie', () => {
    expect(nearestUnit('year', ['day', 'week'])).toBe('week');
    expect(nearestUnit('week', ['day', 'month'])).toBe('month');
    expect(nearestUnit('month', [])).toBeNull();
    expect(chartBarUnit('trend', range('2026-01-01', '2026-02-01'))).toBeNull();
    expect(chartBarUnit('day', range('2020-01-01', '2026-02-01'))).toBe('month');
  });

  it('bins by year and labels every one', () => {
    const totals = new Map<string, DayTotal>([
      ['2024-03-01', { total: 10, count: 1 }],
      ['2025-07-01', { total: 5, count: 1 }],
    ]);
    const timeline = buildTimeline(totals, keyToDate('2024-02-01'), keyToDate('2025-12-31'), 'auto', 'rate', 'year');
    expect(timeline.unit).toBe('year');
    expect(timeline.bins.map((b) => [b.key, b.total, b.fullLabel])).toEqual([
      ['2024-02-01', 10, '2024'],
      ['2025-01-01', 5, '2025'],
    ]);
    expect(timeline.ticks.map((tick) => tick.label)).toEqual(['2024', '2025']);
  });
});
