<script lang="ts">
  import Segmented from './Segmented.svelte';
  import { barUnitsFor, chartBarUnit, type ChartMode } from '../lib/timeline';
  import { t } from '../lib/i18n/index.svelte';

  /**
   * Trend or bars for a time chart. Only the bar sizes that suit the range are
   * offered; a size picked for another range shows as the nearest one here,
   * and comes back with a range that has it.
   */
  let {
    mode = $bindable(),
    range,
  }: {
    mode: ChartMode;
    range: { start: Date; end: Date } | null;
  } = $props();

  const options = $derived<{ value: ChartMode; label: string }[]>([
    { value: 'trend', label: t.stats.chart.modes.trend },
    ...(range ? barUnitsFor(range.start, range.end) : []).map((unit) => ({
      value: unit,
      label: t.stats.chart.modes[unit],
    })),
  ]);
</script>

{#if options.length > 1}
  <Segmented
    value={chartBarUnit(mode, range) ?? 'trend'}
    {options}
    onchange={(value) => (mode = value)}
    label={t.stats.chart.modeLabel}
  />
{/if}
