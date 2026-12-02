<script lang="ts">
  /**
   * A row of text format toggles (bold, lists…) and the heading menu. Purely
   * visual: the editor that owns the text says which are active and applies them.
   * Shown above the keyboard on phones (`EntryEditor`) and over a selection
   * on desktop (`RichEditor`).
   */
  import { tooltip } from '../lib/tooltip';
  import { t } from '../lib/i18n/index.svelte';
  import HeadingMenu from './HeadingMenu.svelte';
  import {
    TEXT_FORMATS,
    type ActiveFormats,
    type HeadingLevel,
    type TextFormatId,
  } from '../lib/text-format';

  let {
    active,
    onToggle,
    onHeading,
    class: className = '',
  }: {
    active: ActiveFormats;
    onToggle: (id: TextFormatId) => void;
    onHeading: (level: HeadingLevel) => void;
    class?: string;
  } = $props();

  const inline = TEXT_FORMATS.filter((format) => format.group === 'inline');
  const block = TEXT_FORMATS.filter((format) => format.group === 'block');
</script>

{#snippet toggles(formats: typeof TEXT_FORMATS)}
  {#each formats as format (format.id)}
    <!-- Pressing doesn't take focus, so the caret, selection and keyboard stay put. -->
    <button
      class="grid h-10 w-10 shrink-0 place-items-center rounded-lg transition-colors sm:h-8 sm:w-8
        {active[format.id] ? 'bg-text text-ink hover:opacity-90' : 'text-muted hover:bg-slate hover:text-text'}"
      aria-label={t.editor.formats[format.id]}
      aria-pressed={!!active[format.id]}
      use:tooltip={{ label: t.editor.formats[format.id], keys: format.keys }}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => onToggle(format.id)}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        {#each format.icon as d (d)}<path {d} />{/each}
      </svg>
    </button>
  {/each}
{/snippet}

<div class="flex items-center gap-0.5 {className}" role="toolbar" aria-label={t.editor.textFormat}>
  {@render toggles(inline)}
  <span class="mx-1 h-5 w-px bg-slate" aria-hidden="true"></span>
  <HeadingMenu level={active.heading ?? 0} onPick={onHeading} />
  {@render toggles(block)}
</div>
