<script lang="ts">
  import { app } from '../lib/store.svelte';
  import ChartModeSwitch from './ChartModeSwitch.svelte';
  import PatternsSection from './PatternsSection.svelte';
  import StatGrid from './StatGrid.svelte';
  import StatTile from './StatTile.svelte';
  import StatsSection from './StatsSection.svelte';
  import TrendChart from './TrendChart.svelte';
  import { keyToDate, monthYearLabel, shortDayLabel } from '../lib/date';
  import { fmt, formatNumber, t } from '../lib/i18n/index.svelte';
  import { deviceIsSouthern, fitDimension, type PatternDimension } from '../lib/patterns';
  import { computeStats, periodLabel, writingPatterns, type DayStat, type StatsPeriod } from '../lib/stats';
  import { compactNumber } from '../lib/chart';
  import { buildTimeline, chartBarUnit, type ChartMode } from '../lib/timeline';

  /**
   * What was written in the period: the headline figures, characters over
   * time, the average by weekday, month, season or year, and the busiest days.
   */
  let {
    period,
    chartMode = $bindable(),
    dimension = $bindable(),
  }: {
    period: StatsPeriod;
    chartMode: ChartMode;
    dimension: PatternDimension;
  } = $props();

  const stats = $derived(computeStats(app.entries, period, new Date(), app.dateFormat));
  const periodText = $derived(periodLabel(period, app.dateFormat));
  const range = $derived(stats.range);

  const barUnit = $derived(chartBarUnit(chartMode, range));
  const timeline = $derived(
    barUnit && range
      ? buildTimeline(stats.days, range.start, range.end, app.dateFormat, 'rate', barUnit)
      : stats.timeline,
  );

  const patterns = $derived(
    writingPatterns(stats, fitDimension(dimension, range), {
      weekStart: app.weekStart,
      southern: app.hemisphere === 'auto' ? deviceIsSouthern() : app.hemisphere === 'south',
    }),
  );

  const percent = (value: number) => formatNumber(value, { style: 'percent', maximumFractionDigits: 0 });
  const perDay = (value: number) => formatNumber(Math.round(value));
  const share = (active: number, days: number) => (days > 0 ? percent(active / days) : '—');

  const streak = $derived(stats.streak);
  const streakIsRecord = $derived(streak.current > 0 && streak.current >= (streak.best?.length ?? 0));
  const days = (count: number) => fmt(t.stats.dayUnit, { count });

  function barWidth(day: DayStat): number {
    const top = stats.ranking[0]?.chars ?? 0;
    if (top <= 0 || day.chars <= 0) return 0;
    return Math.max(2, (day.chars / top) * 100);
  }

  function openDay(day: DayStat) {
    app.openDay(day.key);
    app.statsOpen = false;
  }
</script>

<StatGrid count={6}>
  <StatTile label={t.stats.writing.entries} value={formatNumber(stats.totalEntries)} sub={periodText} />
  <StatTile
    label={t.stats.writing.words}
    value={formatNumber(stats.totalWords)}
    sub={fmt(t.stats.characters, { count: stats.totalChars })}
  />
  <StatTile
    label={t.stats.writing.averageEntry}
    value={stats.totalEntries > 0 ? formatNumber(Math.round(stats.totalWords / stats.totalEntries)) : '—'}
    unit={stats.totalEntries > 0 ? fmt(t.stats.writing.wordUnit, { count: Math.round(stats.totalWords / stats.totalEntries) }) : undefined}
    sub={fmt(t.stats.characters, { count: Math.round(stats.averageChars) })}
  />
  <StatTile
    label={t.stats.writing.daysWritten}
    value={share(stats.daysWritten, stats.writableDays)}
    sub={fmt(t.stats.writing.daysWrittenOf, { done: formatNumber(stats.daysWritten), count: stats.writableDays })}
  />
  <StatTile
    label={t.stats.writing.currentStreak}
    value={formatNumber(streak.current)}
    unit={days(streak.current)}
    sub={streak.current === 0
      ? stats.firstWritten
        ? t.stats.writing.noStreak
        : t.stats.writing.neverWritten
      : streakIsRecord
        ? t.stats.writing.streakIsRecord
        : t.stats.writing.streakOngoing}
    color={streakIsRecord ? 'var(--color-sun)' : undefined}
  />
  <StatTile
    label={t.stats.writing.longestStreak}
    value={streak.best ? formatNumber(streak.best.length) : '—'}
    unit={streak.best ? days(streak.best.length) : undefined}
    sub={streak.best
      ? fmt(t.stats.writing.streakUntil, { date: monthYearLabel(keyToDate(streak.best.end)) })
      : t.stats.writing.neverWritten}
  />
</StatGrid>

<StatsSection title={barUnit ? t.stats.writing.charactersWritten : t.stats.writing.charactersPerDay}>
  {#snippet controls()}
    <ChartModeSwitch bind:mode={chartMode} {range} />
  {/snippet}
  {#if timeline.bins.length > 0 && stats.totalChars > 0}
    <TrendChart {timeline} label={t.stats.writing.chartLabel} bars={barUnit !== null}>
      {#snippet tooltip(bin)}
        <p class="text-xs whitespace-nowrap text-text">
          {fmt(t.stats.writing.chartTotals, {
            characters: fmt(t.stats.characters, { count: bin.total }),
            entries: fmt(t.common.entries, { count: bin.count }),
          })}
        </p>
        <p class="text-[0.65rem] whitespace-nowrap text-muted">
          {#if barUnit}
            {fmt(t.stats.perDay, { value: perDay(bin.value) })}
          {:else}
            {fmt(t.stats.writing.chartPerDayAverage, {
              value: perDay(bin.average ?? 0),
              count: timeline.averageDays,
            })}
          {/if}
        </p>
      {/snippet}
    </TrendChart>
  {:else}
    <div
      class="grid h-48 place-items-center rounded-xl border border-dashed border-slate px-4 text-center text-sm text-muted"
    >
      {stats.totalEntries === 0 ? t.stats.writing.noEntries : t.stats.writing.nothingWritten}
    </div>
  {/if}
</StatsSection>

{#if stats.totalEntries > 0}
  <PatternsSection
    {patterns}
    bind:dimension
    {range}
    format={(value) => compactNumber(Math.round(value))}
    describe={(bucket) =>
      fmt(t.stats.patterns.bucketWriting, {
        label: bucket.fullLabel,
        value: perDay(bucket.value ?? 0),
        share: share(bucket.active, bucket.days),
      })}
    sub={(bucket) => (bucket.days > 0 ? share(bucket.active, bucket.days) : undefined)}
  >
    {#snippet legend()}
      <span class="flex items-center gap-1.5">
        <span class="inline-block h-2.5 w-1.5 rounded-[1px] bg-text/30"></span>
        {t.stats.patterns.charactersPerDay}
      </span>
      <span class="flex items-center gap-1.5">
        <span class="tabular-nums text-muted/70">%</span>
        {t.stats.patterns.shareWritten}
      </span>
    {/snippet}
  </PatternsSection>
{/if}

<StatsSection title={t.stats.writing.topDays} hint={t.stats.writing.topDaysHint}>
  {#if stats.ranking.length > 0}
    <ol class="-mx-2 space-y-0.5">
      {#each stats.ranking as day, i (day.key)}
        <li>
          <button
            type="button"
            class="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-slate-soft"
            onclick={() => openDay(day)}
          >
            <span class="w-5 shrink-0 text-right text-xs tabular-nums {i === 0 ? 'text-sun' : 'text-muted'}">
              {i + 1}
            </span>
            <span class="min-w-0 flex-1">
              <span class="flex items-baseline justify-between gap-3">
                <span class="truncate text-sm text-text">{shortDayLabel(day.date, app.dateFormat)}</span>
                <span class="shrink-0 text-xs tabular-nums text-muted">
                  {formatNumber(day.chars)}
                </span>
              </span>
              <span class="mt-1.5 block h-1 overflow-hidden rounded-full bg-slate">
                <span class="block h-full rounded-full {i === 0 ? 'bg-sun' : 'bg-muted'}" style:width="{barWidth(day)}%"></span>
              </span>
            </span>
          </button>
        </li>
      {/each}
    </ol>
  {:else}
    <p class="rounded-xl border border-dashed border-slate px-4 py-6 text-center text-sm text-muted">
      {t.stats.writing.noEntries}
    </p>
  {/if}
</StatsSection>
