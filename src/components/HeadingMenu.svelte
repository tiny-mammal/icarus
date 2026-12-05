<script lang="ts">
  /**
   * The heading button of the format bar: it opens a small menu above itself
   * (below when there is no room) to pick normal text or a heading level.
   * Like the other format buttons it never takes focus, so the caret and the
   * phone keyboard stay put; typing, a press elsewhere, Escape or Back close it.
   */
  import { scale } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { clickOutside } from '../lib/actions';
  import { holdLayer } from '../lib/back-button.svelte';
  import { tooltip } from '../lib/tooltip';
  import { t } from '../lib/i18n/index.svelte';
  import { HEADING_ICON, HEADING_OPTIONS, type HeadingLevel } from '../lib/text-format';

  let {
    level,
    onPick,
  }: {
    /** The current block's heading level; 0 is normal text. */
    level: number;
    onPick: (level: HeadingLevel) => void;
  } = $props();

  let open = $state(false);
  const label = (option: HeadingLevel) =>
    option === 0 ? t.editor.formats.paragraph : t.editor.formats[`heading${option}`];
  const icon = $derived(HEADING_OPTIONS.find((option) => option.level === level && level > 0)?.icon ?? HEADING_ICON);

  function pick(option: HeadingLevel) {
    open = false;
    onPick(option);
  }

  /** While open: a layer for Escape and Back, closed by any other key (typing). */
  function menu(node: HTMLElement) {
    const release = holdLayer(node);
    // Above the button unless that would leave the viewport.
    if (node.getBoundingClientRect().top < 8) node.dataset.side = 'below';
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') open = false;
    };
    node.addEventListener('keydown', onEscape);
    window.addEventListener('keydown', onKey, true);
    return {
      destroy() {
        release();
        node.removeEventListener('keydown', onEscape);
        window.removeEventListener('keydown', onKey, true);
      },
    };
  }
</script>

<div class="relative" use:clickOutside={() => (open = false)}>
  <button
    class="grid h-10 w-10 shrink-0 place-items-center rounded-lg transition-colors sm:h-8 sm:w-8
      {level > 0 ? 'bg-text text-ink hover:opacity-90' : 'text-muted hover:bg-slate hover:text-text'}"
    aria-label={t.editor.formats.heading}
    aria-haspopup="menu"
    aria-expanded={open}
    use:tooltip={open ? null : t.editor.formats.heading}
    onmousedown={(e) => e.preventDefault()}
    onclick={() => (open = !open)}
  >
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      {#each icon as d (d)}<path {d} />{/each}
    </svg>
  </button>

  {#if open}
    <!-- Corners follow the items' (radius + padding + border), as in the selection menu. -->
    <div
      use:menu
      class="group absolute bottom-full left-1/2 z-popover mb-2 w-48 [transform:translateX(-50%)] origin-bottom rounded-[calc(var(--radius-lg)+0.25rem+1px)] border border-slate bg-surface p-1 shadow-2xl shadow-black/50
        data-[side=below]:top-full data-[side=below]:bottom-auto data-[side=below]:mt-2 data-[side=below]:mb-0 data-[side=below]:origin-top"
      transition:scale={{ duration: 130, start: 0.95, easing: cubicOut }}
      role="menu"
      aria-label={t.editor.formats.heading}
    >
      {#each HEADING_OPTIONS as option (option.level)}
        {@const checked = option.level === level}
        <button
          class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors sm:py-1.5
            {checked ? 'bg-text text-ink' : 'text-muted hover:bg-slate hover:text-text'}"
          role="menuitemradio"
          aria-checked={checked}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => pick(option.level)}
        >
          <svg class="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            {#each option.icon as d (d)}<path {d} />{/each}
          </svg>
          <span class="truncate">{label(option.level)}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>
