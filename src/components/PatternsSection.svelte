<script lang="ts">
  import type { Snippet } from 'svelte';
  import BucketChart, { type Bucket } from './BucketChart.svelte';
  import Segmented from './Segmented.svelte';
  import StatsSection from './StatsSection.svelte';
  import { PATTERN_DIMENSIONS, dimensionFits, fitDimension, type PatternBucket, type PatternDimension, type Patterns } from '../lib/patterns';
  import { fmt, t } from '../lib/i18n/index.svelte';

  /**
   * An average by weekday, month, season or year, with the highest, overall
   * and lowest figures above the bars. The caller computes the patterns for
   * the dimension chosen here and says how each bar reads.
   */
  let {
    patterns,
    dimension = $bindable(),
    range,
    format,
    describe = (bucket) => fmt(t.stats.patterns.bucket, { label: bucket.fullLabel, value: format(bucket.value!) }),
    color,
    sub,
    min = 0,
    max,
    reference,
    measure,
    legend,
  }: {
    patterns: Patterns | null;
    dimension: PatternDimension;
    range: { start: Date; end: Date } | null;
    format: (value: number) => string;
    describe?: (bucket: PatternBucket) => string;
    /** A bar's colour; the highest lights up when unset. */
    color?: (bucket: PatternBucket) => string | undefined;
    /** A second figure under a bar's label. */
    sub?: (bucket: PatternBucket) => string | undefined;
    min?: number;
    max?: number;
    reference?: { value: number };
    /** A control beside the dimensions, choosing what is averaged. */
    measure?: Snippet;
    /** What the bars and figures below them are. */
    legend?: Snippet;
  } = $props();

  const dimensions = $derived(
    PATTERN_DIMENSIONS.filter((d) => !range || dimensionFits(d, range)).map((value) => ({
      value,
      label: t.stats.patterns.dimensions[value],
    })),
  );

  const shown = $derived(fitDimension(dimension, range));

  const buckets = $derived<Bucket[]>(
    patterns?.buckets.map((bucket) => ({
      label: bucket.label,
      value: bucket.value,
      display: bucket.value === null ? '' : format(bucket.value),
      color: color ? color(bucket) : bucket === patterns.peak ? 'var(--color-sun)' : undefined,
      sub: sub?.(bucket),
      description: bucket.value === null ? bucket.fullLabel : describe(bucket),
    })) ?? [],
  );

  const figures = $derived(
    patterns
      ? [
          { label: t.stats.patterns.highest, name: patterns.peak?.fullLabel, value: patterns.peak?.value },
          { label: t.stats.patterns.average, name: undefined, value: patterns.overall },
          { label: t.stats.patterns.lowest, name: patterns.low?.fullLabel, value: patterns.low?.value },
        ]
      : [],
  );
</script>

<StatsSection title={t.stats.patterns.titles[shown]}>
  {#snippet controls()}
    {@render measure?.()}
    <Segmented value={shown} options={dimensions} onchange={(value) => (dimension = value)} label={t.stats.patterns.dimensionLabel} />
  {/snippet}

  {#if patterns && patterns.overall !== null}
    <dl class="mb-4 grid grid-cols-3 gap-4">
      {#each figures as figure, i (i)}
        <div class="min-w-0 {i === 1 ? 'text-center' : i === 2 ? 'text-right' : ''}">
          <dt class="text-xs text-muted">{figure.label}</dt>
          {#if figure.value === null || figure.value === undefined}
            <dd class="mt-0.5 text-sm text-muted">—</dd>
          {:else if figure.name}
            <dd class="mt-0.5 truncate text-sm font-medium text-text">{figure.name}</dd>
            <dd class="truncate text-xs tabular-nums text-muted">{format(figure.value)}</dd>
          {:else}
            <dd class="mt-0.5 text-sm font-medium tabular-nums text-text">{format(figure.value)}</dd>
          {/if}
        </div>
      {/each}
    </dl>
    <BucketChart {buckets} label={t.stats.patterns.titles[shown]} {min} {max} {reference} />
    {#if legend}
      <div class="mt-2 flex items-center justify-end gap-4 text-[0.65rem] text-muted">{@render legend()}</div>
    {/if}
  {:else}
    <p class="rounded-xl border border-dashed border-slate px-4 py-8 text-center text-sm text-muted">
      {t.stats.patterns.noData}
    </p>
  {/if}
</StatsSection>
