<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * The headline figures as one ruled block: hairlines between the tiles
   * instead of a box around each, so they read as one set of numbers. Rows are
   * always full, so no empty cell shows: give the number of tiles.
   */
  let { count, children }: { count: number; children: Snippet } = $props();

  const columns = $derived(
    count % 3 === 0 ? 'grid-cols-2 sm:grid-cols-3' : count % 4 === 0 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2',
  );
</script>

<div class="grid gap-px overflow-hidden rounded-xl border border-slate bg-slate {columns}">
  {@render children()}
</div>
