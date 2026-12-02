<script lang="ts" module>
  /** One bar: a group of days (a weekday, a month, a score…) and its value. */
  export interface Bucket {
    label: string;
    /** Null draws no bar, for a group with nothing in it. */
    value: number | null;
    /** The value as written above the bar. */
    display: string;
    /** The bar's colour; a quiet tone of the text when unset. */
    color?: string;
    /** A second figure under the label, e.g. a share of days. */
    sub?: string;
    /** The bar in words, for its tooltip and for assistive tech. */
    description: string;
  }
</script>

<script lang="ts">
  import { tooltip } from '../lib/tooltip';

  /**
   * A row of bars for values that come in groups rather than over time: the
   * score distribution, or an average by weekday, month, season or year.
   */
  let {
    buckets,
    label,
    min = 0,
    max,
    reference,
  }: {
    buckets: readonly Bucket[];
    /** What the bars show, for assistive tech. */
    label: string;
    /** The value a bar starts from (the lowest score, say). */
    min?: number;
    /** The value of the tallest possible bar; the highest value when unset. */
    max?: number;
    /** A level worth marking across the bars, such as a pass mark (the caller's legend names it). */
    reference?: { value: number };
  } = $props();

  const PLOT = 104;
  const top = $derived(max ?? Math.max(min, ...buckets.map((bucket) => bucket.value ?? min)));
  const heightOf = (value: number) =>
    top > min ? Math.max(3, ((Math.min(value, top) - min) / (top - min)) * PLOT) : 3;

  // Figures above the bars only where there's room for them.
  let width = $state(0);
  const roomy = $derived(buckets.length > 0 && width / buckets.length >= 30);
  const hasSub = $derived(buckets.some((bucket) => bucket.sub));
</script>

<div bind:clientWidth={width}>
  <ul class="relative flex items-end gap-1.5 border-b border-faint" style:height="{PLOT + 18}px" aria-label={label}>
    {#if reference && top > min}
      <li
        class="pointer-events-none absolute inset-x-0 border-t border-dashed border-sun opacity-75"
        style:bottom="{heightOf(reference.value)}px"
        aria-hidden="true"
      ></li>
    {/if}
    {#each buckets as bucket, i (i)}
      <li
        class="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
        aria-label={bucket.description}
        use:tooltip={bucket.description}
      >
        {#if roomy && bucket.value !== null}
          <span class="text-[0.6rem] whitespace-nowrap tabular-nums text-muted">{bucket.display}</span>
        {/if}
        {#if bucket.value !== null}
          <span
            class="block w-full max-w-14 rounded-t-[3px] transition-opacity group-hover:opacity-100 {bucket.color ? 'opacity-90' : 'bg-text opacity-25'}"
            style:height="{heightOf(bucket.value)}px"
            style:background-color={bucket.color}
          ></span>
        {/if}
      </li>
    {/each}
  </ul>
  <div class="mt-1.5 flex gap-1.5" aria-hidden="true">
    {#each buckets as bucket, i (i)}
      <span class="min-w-0 flex-1 truncate text-center text-[0.65rem] text-muted">{bucket.label}</span>
    {/each}
  </div>
  {#if hasSub}
    <div class="mt-0.5 flex gap-1.5" aria-hidden="true">
      {#each buckets as bucket, i (i)}
        <span class="min-w-0 flex-1 truncate text-center text-[0.6rem] tabular-nums text-muted/70">{bucket.sub ?? ''}</span>
      {/each}
    </div>
  {/if}
</div>
