<script lang="ts">
  import type { Snippet } from 'svelte';

  /** A section of the statistics: a heading, controls or a hint beside it, and its content. */
  let {
    title,
    hint,
    controls,
    children,
  }: {
    title: string;
    hint?: string;
    controls?: Snippet;
    children: Snippet;
  } = $props();
</script>

<section class="mt-8" aria-label={title}>
  <div class="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    <h3 class="text-sm font-medium text-text">{title}</h3>
    {#if controls}
      <div class="flex flex-wrap items-center gap-2">{@render controls()}</div>
    {:else if hint}
      <p class="text-right text-[0.7rem] text-muted">{hint}</p>
    {/if}
  </div>
  {@render children()}
</section>
