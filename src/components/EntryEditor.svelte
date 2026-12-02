<script lang="ts" module>
  /** Which field takes focus when the editor opens. */
  /**
   * Which field takes focus when the editor opens, and where its caret goes:
   * after the `at`-th visible character (as tapped in the reader), or the end.
   */
  export type EditorFocus = {
    field: 'title' | 'location' | 'body';
    at: number | 'end';
  } | null;
</script>

<script lang="ts">
  import BusyLabel from './BusyLabel.svelte';
  import { tooltip } from '../lib/tooltip';
  import { app } from '../lib/store.svelte';
  import { spellCheck } from '../lib/actions';
  import { dateKey } from '../lib/date';
  import { devError } from '../lib/log';
  import { loadRichEditor } from '../lib/editor-loader';
  import { indexAfterVisible } from '../lib/caret';
  import { i18n, t } from '../lib/i18n/index.svelte';
  import DatePicker from './DatePicker.svelte';
  import DayTracker from './DayTracker.svelte';
  import PaneSizeToggle from './PaneSizeToggle.svelte';
  import FormatBar from './FormatBar.svelte';
  import { viewport } from '../lib/viewport.svelte';
  import type { ActiveFormats, HeadingLevel, TextFormatId } from '../lib/text-format';

  /**
   * The day pane in writing mode: the entry being written or revised, laid
   * out like the reader (title, location, body) so switching between the two
   * feels like the text simply became editable. Work autosaves to drafts:
   * minimizing parks it in the strip for a moment, "Save draft" puts it away
   * for another day and "Save" commits it to the diary.
   */
  let { focus = null }: { focus?: EditorFocus } = $props();

  let RichEditor = $state<(typeof import('./RichEditor.svelte'))['default'] | null>(null);
  loadRichEditor()
    .then((module) => (RichEditor = module.default))
    .catch((err) => devError('EntryEditor: could not load the editor', err));

  let body = $state<{
    undo(): void;
    redo(): void;
    format(id: TextFormatId): void;
    heading(level: HeadingLevel): void;
  }>();
  let canUndo = $state(false);
  let canRedo = $state(false);
  let formats = $state<ActiveFormats>({});
  let bodyFocused = $state(false);

  let saving = $state(false);
  let titleEl = $state<HTMLInputElement | null>(null);
  let locationEl = $state<HTMLInputElement | null>(null);

  // Applied once, when the editor opens; the pane mounts it per session.
  // svelte-ignore state_referenced_locally
  const initial = focus;
  const bodyFocus = initial?.field === 'body' ? initial.at : null;
  $effect(() => {
    const input = initial?.field === 'title' ? titleEl : initial?.field === 'location' ? locationEl : null;
    if (!input || !initial) return;
    input.focus();
    const end = input.value.length;
    const at = initial.at === 'end' ? end : (indexAfterVisible(input.value, initial.at) ?? end);
    input.setSelectionRange(at, at);
  });

  // Entries written for another day shouldn't be invited as "today's" chapter.
  const bodyPlaceholder = $derived(
    app.draftDateKey === dateKey(new Date())
      ? t.editor.bodyPlaceholderToday
      : t.editor.bodyPlaceholderOtherDay,
  );

  // Autosave: whenever a field changes, schedule a debounced write to the
  // persisted draft store, so an unsaved entry survives a crash, a power cut,
  // or quitting the app mid-sentence.
  $effect(() => {
    void app.draftTitle;
    void app.draftLocation;
    void app.draftContent;
    void app.draftDateKey;
    app.scheduleDraftSave();
  });

  async function commit() {
    saving = true;
    await app.commit();
    saving = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void commit();
    }
    // Escape is handled globally (App.svelte): it goes back to reading.
  }
</script>

<!--
  Undo / redo for the body (title and location keep their native undo).
  Pressing doesn't take focus, so the caret and the phone keyboard stay put.
-->
{#snippet historyButton(label: string, keys: string[], enabled: boolean, run: () => void, path: string)}
  <button
    class="grid h-10 w-10 place-items-center rounded-lg text-muted transition-colors hover:bg-slate hover:text-text disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted sm:h-8 sm:w-8"
    aria-label={label}
    use:tooltip={{ label, keys }}
    disabled={!enabled}
    onmousedown={(e) => e.preventDefault()}
    onclick={run}
  >
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d={path}/></svg>
  </button>
{/snippet}

<!-- Keydown is delegated from the fields within (Cmd/Ctrl+Enter). -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="flex min-h-0 flex-1 flex-col"
  onkeydown={onKeydown}
  role="form"
  aria-label={app.editingUid ? t.editor.editEntry : t.editor.newEntry}
>
  <header
    class="flex items-center justify-between gap-2 border-b border-slate py-3 pr-2 pl-4 sm:gap-8 sm:py-5 sm:pr-[var(--pane-gutter)] sm:pl-[calc(var(--pane-gutter)-0.25rem)]"
  >
    <div class="flex min-w-0 items-center gap-3 sm:flex-1 sm:gap-4">
      <DatePicker bind:value={app.draftDateKey} align="left" />
      <!-- The day being written about: its score and habits, without leaving the text.
        On phones it yields to the date (and clips) when the buttons leave little room. -->
      <div class="min-w-0 max-sm:overflow-hidden sm:flex-1">
        <DayTracker dayKey={app.draftDateKey} writing />
      </div>
    </div>
    <div class="flex shrink-0 items-center gap-1">
      <!-- Only once there is history, so a fresh entry keeps a quiet header. -->
      {#if canUndo || canRedo}
        {@render historyButton(t.common.undo, ['⌘/Ctrl', 'Z'], canUndo, () => body?.undo(), 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11')}
        {@render historyButton(t.editor.redo, ['⌘/Ctrl', '⇧', 'Z'], canRedo, () => body?.redo(), 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13')}
      {/if}
      <PaneSizeToggle />
      <!-- Minimize when leaving keeps work waiting in the strip; else just close. -->
      <button
        class="grid h-10 w-10 place-items-center rounded-lg text-muted transition-colors hover:bg-slate hover:text-text sm:h-8 sm:w-8"
        aria-label={app.editorHasChanges ? t.editor.minimize : t.common.close}
        use:tooltip={{
          label: app.editorHasChanges ? t.editor.minimizeHint : t.common.close,
          keys: ['Esc'],
        }}
        onclick={() => app.closeEditor()}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          {#if app.editorHasChanges}<path d="m6 9 6 6 6-6"/>{:else}<path d="M18 6 6 18M6 6l12 12"/>{/if}
        </svg>
      </button>
    </div>
  </header>

  <!--
    Same paddings and type as the reader, so text stays where it was. Like the
    reader, title and subtitle scroll away with the body instead of staying
    pinned, which matters on phones once the keyboard takes half the screen.
  -->
  <div
    class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-5 pt-5 [scroll-padding-block:2rem] sm:px-[var(--pane-gutter)] sm:pt-6"
  >
    <input
      bind:this={titleEl}
      class="w-full bg-transparent text-xl font-semibold tracking-tight text-text placeholder:text-muted focus:outline-none"
      placeholder={t.editor.titlePlaceholder}
      bind:value={app.draftTitle}
      use:spellCheck={{ enabled: app.spellcheck, lang: app.spellLocales[0] ?? i18n.locale }}
    />
    <input
      bind:this={locationEl}
      class="mt-1 w-full bg-transparent text-sm text-muted placeholder:text-muted/70 focus:outline-none"
      placeholder={t.editor.locationPlaceholder}
      bind:value={app.draftLocation}
      use:spellCheck={{ enabled: app.spellcheck, lang: app.spellLocales[0] ?? i18n.locale }}
    />

    {#if RichEditor}
      <RichEditor
        class="mt-4 w-full flex-1 cursor-text pb-8"
        placeholder={bodyPlaceholder}
        focusAt={bodyFocus}
        bind:this={body}
        bind:canUndo
        bind:canRedo
        bind:formats
        bind:focused={bodyFocused}
        bind:value={app.draftContent}
      />
    {:else}
      <!-- Same footprint while the editor chunk loads, so nothing jumps. -->
      <div class="mt-4 w-full flex-1"></div>
    {/if}
  </div>

  <!-- Phones: format buttons ride above the keyboard while the body is being
    typed in. Desktop formats from a menu over the selection (RichEditor). -->
  {#if viewport.compact && bodyFocused}
    <FormatBar
      class="border-t border-slate px-2 py-1"
      active={formats}
      onToggle={(id) => body?.format(id)}
      onHeading={(level) => body?.heading(level)}
    />
  {/if}

  <footer
    class="flex items-center justify-end gap-2 border-t border-slate px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-[var(--pane-gutter)]"
  >
    <!-- Puts the work away for another day; minimizing (header) keeps it at hand. -->
    <button
      class="shrink-0 whitespace-nowrap rounded-lg px-4 py-2 max-[359px]:px-3 text-sm font-medium text-muted transition-colors hover:bg-slate hover:text-text disabled:pointer-events-none disabled:opacity-50"
      aria-label={t.editor.saveDraft}
      onclick={() => app.shelveDraft()}
      disabled={saving || !app.editorHasChanges}
    >
      <span class="max-[359px]:hidden">{t.editor.saveDraft}</span><span class="min-[360px]:hidden">{t.editor.saveDraftShort}</span>
    </button>
    <button
      class="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-text px-4 py-2 max-[359px]:px-3 text-sm font-medium text-ink transition-opacity hover:opacity-90 disabled:opacity-50"
      aria-label={t.editor.saveEntry}
      onclick={commit}
      disabled={saving}
    >
      <span><BusyLabel busy={saving}>{saving ? t.editor.saving : t.editor.save}</BusyLabel></span>
      <span class="hidden items-center gap-1 text-ink/60 sm:flex">
        <kbd class="font-mono text-xs">⌘/Ctrl</kbd>
        <kbd class="font-mono text-xs">↵</kbd>
      </span>
    </button>
  </footer>
</div>
