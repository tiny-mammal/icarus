<script lang="ts">
  import { app } from '../lib/store.svelte';
  import BucketChart from './BucketChart.svelte';
  import ChartModeSwitch from './ChartModeSwitch.svelte';
  import HabitMarkIcon from './HabitMarkIcon.svelte';
  import HabitStatsRow from './HabitStatsRow.svelte';
  import PatternsSection from './PatternsSection.svelte';
  import RunStatTile from './RunStatTile.svelte';
  import Select from './Select.svelte';
  import StatGrid from './StatGrid.svelte';
  import StatTile from './StatTile.svelte';
  import StatsSection from './StatsSection.svelte';
  import TrendChart from './TrendChart.svelte';
  import { deviceIsSouthern, fitDimension, type PatternDimension } from '../lib/patterns';
  import type { StatsPeriod } from '../lib/stats';
  import { sunColor } from '../lib/sun';
  import { buildTimeline, chartBarUnit, type ChartMode } from '../lib/timeline';
  import { computeTrackerStats, habitPatterns, scorePatterns } from '../lib/tracker-stats';
  import { fmt, formatNumber, t } from '../lib/i18n/index.svelte';

  /**
   * How the day scores and the habits went in the period: the headline
   * figures, the score over time, averages by weekday, month, season or year
   * (of the score or a habit), the score's distribution and every habit.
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

  const oneDecimal = (n: number) => formatNumber(n, { maximumFractionDigits: 1 });
  const percent = (n: number) => formatNumber(n, { style: 'percent', maximumFractionDigits: 0 });

  const stats = $derived(computeTrackerStats(app.tracker, period, new Date(), app.dateFormat));
  const range = $derived(stats.range);
  const score = $derived(stats.score);
  const run = $derived(score.run);
  // A run still going that is also the longest ever is the one to light up.
  const runIsRecord = $derived(
    run !== null && run.passed && run.length >= (score.best?.length ?? 0),
  );

  const barUnit = $derived(chartBarUnit(chartMode, range));
  const timeline = $derived(
    barUnit && range
      ? buildTimeline(score.days, range.start, range.end, app.dateFormat, 'mean', barUnit)
      : score.timeline,
  );

  // What the averages are of: the day's score, or how often a habit was done.
  const SCORE = 'score';
  let metric = $state<string>(SCORE);
  const measured = $derived(stats.habits.filter((habit) => habit.since !== null));
  const habit = $derived(measured.find((h) => h.habit.id === metric) ?? null);
  const measures = $derived([
    { value: SCORE, label: t.stats.patterns.score },
    ...measured.map((h) => ({ value: h.habit.id, label: h.habit.name })),
  ]);
  const patternOptions = $derived({ weekStart: app.weekStart, southern: app.hemisphere === 'auto' ? deviceIsSouthern() : app.hemisphere === 'south' });
  const patterns = $derived.by(() => {
    if (!range) return null;
    const by = fitDimension(dimension, range);
    return habit
      ? habitPatterns(app.tracker, habit, range, by, patternOptions)
      : scorePatterns(app.tracker, range, by, patternOptions);
  });

  const distribution = $derived(
    score.distribution.map((count, i) => {
      const value = i + 1;
      return {
        label: String(value),
        value: count > 0 ? count : null,
        display: formatNumber(count),
        color: sunColor({ value, scale: score.scale }, 0.8),
        description: fmt(t.stats.tracking.scoreDays, { value, days: fmt(t.common.days, { count }) }),
      };
    }),
  );
</script>

{#if stats.empty}
  <p class="rounded-xl border border-dashed border-slate px-4 py-10 text-center text-sm text-muted">
    {t.stats.tracking.nothingTracked}
  </p>
{:else}
  <StatGrid count={app.tracker.passStreak ? 4 : 2}>
    <StatTile
      label={t.stats.tracking.averageScore}
      value={score.average === null ? '—' : oneDecimal(score.average)}
      unit={score.average === null ? undefined : `/ ${score.scale}`}
      sub={fmt(t.stats.tracking.daysScored, { count: score.scored })}
      color={score.average === null
        ? undefined
        : sunColor({ value: score.average, scale: score.scale })}
    />
    <StatTile
      label={t.stats.tracking.passingDays}
      value={score.passRate === null ? '—' : percent(score.passRate)}
      sub={fmt(t.stats.tracking.passedOfScored, { passed: formatNumber(score.passed), count: score.scored })}
    />
    {#if app.tracker.passStreak}
      <StatTile
        label={t.stats.tracking.currentRun}
        value={run ? formatNumber(run.length) : '—'}
        unit={run ? fmt(t.stats.dayUnit, { count: run.length }) : undefined}
        sub={run
          ? run.passed
            ? t.stats.tracking.runPassing
            : t.stats.tracking.runFailing
          : t.stats.tracking.runNothingScored}
        color={runIsRecord ? 'var(--color-sun)' : undefined}
      />
      <RunStatTile {score} />
    {/if}
  </StatGrid>

  <StatsSection title={t.stats.tracking.scoreOverTime}>
    {#snippet controls()}
      <ChartModeSwitch bind:mode={chartMode} {range} />
    {/snippet}
    {#if score.scored > 0}
      <TrendChart
        {timeline}
        label={t.stats.tracking.chartLabel}
        yMin={1}
        yMax={score.scale}
        ticks={[1, Math.ceil(score.scale / 2), score.scale]}
        reference={{ value: score.passMark, label: fmt(t.stats.tracking.passMark, { score: score.passMark }) }}
        rate={false}
        bars={barUnit !== null}
        format={oneDecimal}
      >
        {#snippet tooltip(bin)}
          <p class="text-xs whitespace-nowrap text-text">
            {#if bin.count > 0}
              {fmt(t.stats.tracking.chartAverage, {
                value: oneDecimal(bin.value),
                days: fmt(t.stats.tracking.daysScored, { count: bin.count }),
              })}
            {:else}
              <span class="text-muted">{t.stats.tracking.chartNoScore}</span>
            {/if}
          </p>
          {#if !barUnit && bin.average !== null}
            <p class="text-[0.65rem] whitespace-nowrap text-muted">
              {fmt(t.stats.tracking.chartMovingAverage, {
                value: oneDecimal(bin.average),
                count: timeline.averageDays,
              })}
            </p>
          {/if}
        {/snippet}
      </TrendChart>
    {:else}
      <div
        class="grid h-48 place-items-center rounded-xl border border-dashed border-slate px-4 text-center text-sm text-muted"
      >
        {t.stats.tracking.noScoredDays}
      </div>
    {/if}
  </StatsSection>

  <PatternsSection
    {patterns}
    bind:dimension
    {range}
    format={habit ? percent : oneDecimal}
    color={habit ? undefined : (bucket) => (bucket.value === null ? undefined : sunColor({ value: bucket.value, scale: score.scale }, 0.8))}
    min={habit ? 0 : 1}
    max={habit ? 1 : score.scale}
    reference={habit ? undefined : { value: score.passMark }}
  >
    {#snippet measure()}
      {#if measures.length > 1}
        <Select
          value={habit ? metric : SCORE}
          options={measures}
          onchange={(value) => (metric = value)}
          label={t.stats.patterns.measureLabel}
          triggerClass="max-w-[10rem]"
          listClass="w-52"
        />
      {/if}
    {/snippet}
    {#snippet legend()}
      {#if !habit}
        <span class="flex items-center gap-1.5">
          <span class="inline-block w-3 border-t border-dashed border-sun"></span>
          {fmt(t.stats.tracking.passMark, { score: score.passMark })}
        </span>
      {/if}
    {/snippet}
  </PatternsSection>

  {#if score.scored > 0}
    <StatsSection title={t.stats.tracking.scoreDistribution} hint={t.stats.tracking.daysGivenEachScore}>
      <BucketChart buckets={distribution} label={t.stats.tracking.daysGivenEachScore} />
    </StatsSection>
  {/if}

  {#if stats.habits.length > 0}
    <StatsSection title={t.stats.habits.title} hint={t.stats.habits.hint}>
      <div class="-mt-3 divide-y divide-slate">
        {#each stats.habits as habitStats (habitStats.habit.id)}
          <HabitStatsRow stats={habitStats} />
        {/each}
      </div>
      <!-- Says what the dots in each habit's last days mean. -->
      <div class="mt-1 flex items-center justify-end gap-4 text-[0.65rem] text-muted">
        <span class="flex items-center gap-1.5"><HabitMarkIcon mark="done" dot />{t.stats.habits.done}</span>
        <span class="flex items-center gap-1.5"><HabitMarkIcon mark="missed" dot />{t.stats.habits.missed}</span>
        <span class="flex items-center gap-1.5"><HabitMarkIcon mark={undefined} dot />{t.stats.habits.notMarked}</span>
      </div>
    </StatsSection>
  {/if}
{/if}
