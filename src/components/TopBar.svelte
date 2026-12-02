<script lang="ts">
  import { tooltip } from '../lib/tooltip';
  import { flushSync, onMount, tick, untrack } from 'svelte';
  import { fade, fly, type TransitionConfig } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { app } from '../lib/store.svelte';
  import {
    appendKey,
    applySuggestion,
    entryLength,
    entryScore,
    parseQuery,
    placesOf,
    runQuery,
    suggest,
    withSort,
    type FilterKey,
    type Sort,
    type Suggestion,
  } from '../lib/filters';
  import type { DiaryEntry } from '../lib/types';
  import SearchOverlay from './SearchOverlay.svelte';
  import DraftsMenu from './DraftsMenu.svelte';
  import WriteButton from './WriteButton.svelte';
  import { updates } from '../lib/updates.svelte';
  import { holdLayer } from '../lib/back-button.svelte';
  import { viewport } from '../lib/viewport.svelte';
  import { fmt, formatNumber, t } from '../lib/i18n/index.svelte';

  let query = $state('');
  let focused = $state(false);
  let activeIndex = $state(0);
  let shownCount = $state(50);
  let inputEl = $state<HTMLInputElement | null>(null);
  let mirrorEl = $state<HTMLElement | null>(null);
  // Where the caret is: suggestions follow the word it is in.
  let caret = $state(0);
  // Bumped each time "Shuffled" is picked, so it deals a new order.
  let shuffleSeed = $state(1);
  let searchButtonEl = $state<HTMLButtonElement | null>(null);
  // Phones fold the search into an icon; tapping it unfolds the field over
  // the whole bar, so it never has to share the width with the actions.
  let searchExpanded = $state(false);

  // The query actually searched trails the field by a task: the keystroke
  // paints first, and a burst of them on a slow phone runs one search, not one
  // per key. Clearing the field applies at once.
  let searched = $state('');
  $effect(() => {
    const next = query;
    if (!next.trim()) {
      searched = next;
      return;
    }
    const timer = setTimeout(() => (searched = next));
    return () => clearTimeout(timer);
  });

  // Opening a hit keeps the query, the batch, the active row and the scroll
  // position of the list. Closing the day it opened brings the results back
  // (`pinned`, without focus, so no keyboard pops up) until the next tap away.
  let resumeOnClose = false;
  let pinned = $state(false);
  let resultsScroll = $state(0);
  $effect(() => {
    if (!searched.trim()) pinned = false;
  });

  // Filters and the sort are words of the query (see `lib/filters.ts`), so the
  // field is the whole state: the sort picked for one search goes away with
  // it, back to the order chosen in Settings.
  const queryContext = $derived({ habits: app.tracker.habits, scoreScale: app.tracker.scoreScale });
  const matchContext = $derived({ tracker: app.tracker, today: new Date() });
  const parsed = $derived(parseQuery(searched, queryContext));
  const sort = $derived<Sort>(parsed.filter.sort ?? app.searchOrder);
  const hits = $derived(runQuery(app.entries, parsed, matchContext, app.searchOrder, shuffleSeed));
  const shownHits = $derived(hits.slice(0, shownCount));

  // The field paints its filter words from the live query, not the searched one.
  const typedTokens = $derived(parseQuery(query, queryContext).tokens);

  type MirrorPart = { kind: 'plain' | 'invalid'; text: string } | { kind: 'filter'; key: string; value: string };
  /** The query as painted under the (transparent) field text: filters stand out. */
  const mirrorParts = $derived.by(() => {
    const parts: MirrorPart[] = [];
    let at = 0;
    for (const token of typedTokens) {
      if (token.start > at) parts.push({ kind: 'plain', text: query.slice(at, token.start) });
      const word = query.slice(token.start, token.end);
      if (token.kind === 'filter' || token.kind === 'pending') {
        const colon = word.indexOf(':') + 1;
        parts.push({ kind: 'filter', key: word.slice(0, colon), value: word.slice(colon) });
      } else {
        parts.push({ kind: token.kind === 'invalid' ? 'invalid' : 'plain', text: word });
      }
      at = token.end;
    }
    if (at < query.length) parts.push({ kind: 'plain', text: query.slice(at) });
    return parts;
  });

  const suggestionData = $derived({
    habits: app.tracker.habits,
    places: placesOf(app.entries),
    years: [...new Set(app.dayKeys.map((key) => Number(key.slice(0, 4))))].reverse(),
    scoreScale: app.tracker.scoreScale,
  });
  const suggestions = $derived(focused ? suggest(query, caret, suggestionData) : null);
  const suggestionCount = $derived(suggestions?.items.length ?? 0);
  // How many entries each suggested value would leave.
  const suggestionCounts = $derived(
    suggestions?.items.map((s) =>
      s.value && s.key !== 'sort'
        ? runQuery(
            app.entries,
            parseQuery(applySuggestion(query, suggestions, s).query, queryContext),
            matchContext,
            app.searchOrder,
          ).length
        : null,
    ) ?? [],
  );

  const summary = $derived.by(() => {
    if (!hits.length) return '';
    let words = 0;
    let scoreSum = 0;
    let scored = 0;
    for (const entry of hits) {
      words += entryLength(entry).words;
      const score = entryScore(entry, app.tracker);
      if (score !== undefined) {
        scoreSum += score;
        scored++;
      }
    }
    return scored
      ? fmt(t.search.wordTotalScore, {
          count: words,
          score: formatNumber(scoreSum / scored, { maximumFractionDigits: 1 }),
        })
      : fmt(t.search.wordTotal, { count: words });
  });

  // Follows the searched query, so results never flash "no matches" while the
  // search catches up with the field. An empty, focused field lists the filters.
  const showResults = $derived(searched.trim().length > 0);
  const open = $derived(focused ? showResults || !!suggestions : pinned && showResults);

  // Back closes the results, then the unfolded search (Escape on the input),
  // instead of the app.
  $effect(() => {
    if ((open || searchExpanded) && inputEl) return holdLayer(inputEl);
  });

  // Results start over with a new query or order.
  $effect(() => {
    void searched;
    void sort;
    shownCount = 50;
    resultsScroll = 0;
    resumeOnClose = false;
  });

  $effect(() => {
    if (!viewport.compact) searchExpanded = false;
  });

  // The day opened from a hit was closed (back, Escape, its close button):
  // show the results again, to pick the next entry to review.
  $effect(() => {
    if (app.selectedKey !== null || !resumeOnClose) return;
    resumeOnClose = false;
    if (!untrack(() => searched).trim()) return;
    if (viewport.compact) searchExpanded = true;
    pinned = true;
  });

  // Tapping away from the restored results dismisses them (the query stays).
  $effect(() => {
    if (!pinned) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      if (target.closest('[data-search-results]') || inputEl?.parentElement?.contains(target)) return;
      pinned = false;
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  });

  function expandSearch() {
    // Mount the field synchronously: focusing it within the tap is what
    // brings up the on-screen keyboard.
    flushSync(() => (searchExpanded = true));
    inputEl?.focus();
  }

  // The active row is the first result, or the first suggestion while a
  // filter is being typed. Rows are suggestions first, then results.
  $effect(() => {
    void searched;
    void query;
    void caret;
    untrack(() => (activeIndex = suggestions?.completing ? 0 : suggestionCount));
  });

  function syncCaret() {
    if (!inputEl) return;
    caret = inputEl.selectionStart ?? query.length;
    if (mirrorEl) mirrorEl.scrollLeft = inputEl.scrollLeft;
  }

  /** Put `next` in the field with the caret at `at`, keeping the focus there. */
  async function setQuery(next: string, at = next.length) {
    query = next;
    caret = at;
    await tick();
    inputEl?.focus();
    inputEl?.setSelectionRange(at, at);
    syncCaret();
  }

  function accept(s: Suggestion) {
    if (!suggestions) return;
    const next = applySuggestion(query, suggestions, s);
    void setQuery(next.query, next.caret);
  }

  function addKey(key: FilterKey) {
    void setQuery(appendKey(query, key));
  }

  function setSort(next: Sort) {
    if (next === 'shuffle') shuffleSeed++;
    const updated = withSort(query, next === app.searchOrder ? null : next);
    // Applies at once: the menu shouldn't wait for the field to settle.
    searched = updated;
    void setQuery(updated);
  }

  function collapseSearch() {
    query = '';
    searchExpanded = false;
  }

  /** Focus the search, unfolding it first on phones. */
  function focusSearch() {
    if (viewport.compact) expandSearch();
    inputEl?.focus();
    inputEl?.select();
  }

  function onBlur() {
    setTimeout(() => {
      focused = false;
      // Leaving an empty search folds it back; a query stays on screen.
      if (!query.trim() && document.activeElement !== inputEl) searchExpanded = false;
    }, 120);
  }

  /**
   * Unfold the search as a circle growing out of its icon (and fold it back
   * into it), Material-style.
   */
  function reveal(node: HTMLElement): TransitionConfig {
    if (viewport.reducedMotion) return { duration: 120, css: (t) => `opacity: ${t}` };
    const bar = node.getBoundingClientRect();
    const icon = searchButtonEl?.getBoundingClientRect();
    const x = icon ? icon.left + icon.width / 2 - bar.left : bar.width;
    const y = bar.height / 2;
    const from = icon ? icon.width / 2 : 0;
    const to = Math.hypot(Math.max(x, bar.width - x), y);
    return {
      duration: 420,
      easing: quintOut,
      css: (t) => `clip-path: circle(${from + (to - from) * t}px at ${x}px ${y}px)`,
    };
  }

  /** Reveal the next result batch without mounting every hit at once. */
  function showMore() {
    shownCount = Math.min(shownCount + 50, hits.length);
  }

  /** The suggestions and results, top to bottom, as the arrow keys walk them. */
  const rowCount = $derived(suggestionCount + (showResults ? hits.length : 0));

  function choose(entry: DiaryEntry) {
    const index = shownHits.indexOf(entry);
    if (index >= 0) activeIndex = index;
    app.jumpToEntry(entry, parsed.filter.text);
    resumeOnClose = true;
    pinned = false;
    // Not after the blur delay: a quick back must not find the results open.
    focused = false;
    searchExpanded = false;
    inputEl?.blur();
  }

  function onKeydown(e: KeyboardEvent) {
    if (!open) {
      if (e.key === 'Escape') {
        collapseSearch();
        inputEl?.blur();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIndex = Math.min(activeIndex + 1, rowCount - 1);
      if (nextIndex - suggestionCount >= shownHits.length) showMore();
      activeIndex = nextIndex;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = Math.max(activeIndex - 1, 0);
    } else if (e.key === 'Tab' && !e.shiftKey && suggestions) {
      e.preventDefault();
      accept(suggestions.items[activeIndex < suggestionCount ? activeIndex : 0]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (suggestions && activeIndex < suggestionCount) {
        accept(suggestions.items[activeIndex]);
        return;
      }
      const hit = shownHits[activeIndex - suggestionCount];
      if (hit) choose(hit);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      collapseSearch();
      inputEl?.blur();
    }
  }

  // Global Cmd/Ctrl+K to focus search from anywhere.
  onMount(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        focusSearch();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
</script>

{#snippet searchField()}
  <div
    class="flex items-center gap-2 rounded-lg border border-slate bg-slate-soft px-3 py-2 transition-colors focus-within:border-faint sm:py-1.5"
  >
    <svg class="shrink-0 text-muted" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
    <!-- The field's own text is transparent: a copy under it, in the same
         font, paints the filter words. Kerning and ligatures are off in both:
         form fields render text differently by browser (Chromium's ignore
         the page's text-rendering), and kerning across the copy's coloured
         spans differs again, either of which would leave the caret adrift. -->
    <div class="relative min-w-0 flex-1 [font-kerning:none] [font-variant-ligatures:none] [text-rendering:optimizeSpeed] *:[font-kerning:none] *:[font-variant-ligatures:none] *:[text-rendering:optimizeSpeed]">
      <div
        bind:this={mirrorEl}
        class="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre text-sm leading-5 text-text"
        aria-hidden="true"
      >{#each mirrorParts as part, i (i)}{#if part.kind === 'filter'}<span class="rounded-[0.3rem] bg-slate shadow-[0_0_0_2px_var(--color-slate)]"><span class="text-muted">{part.key}</span><span class="text-sun">{part.value}</span></span>{:else if part.kind === 'invalid'}<span class="text-muted underline decoration-muted decoration-wavy underline-offset-4">{part.text}</span>{:else}{part.text}{/if}{/each}</div>
      <input
        bind:this={inputEl}
        bind:value={query}
        onfocus={() => {
          focused = true;
          pinned = false;
          syncCaret();
        }}
        onblur={onBlur}
        onkeydown={onKeydown}
        oninput={syncCaret}
        onkeyup={syncCaret}
        onclick={syncCaret}
        onscroll={syncCaret}
        type="text"
        enterkeyhint="search"
        aria-label={t.nav.searchEntries}
        aria-autocomplete="list"
        placeholder={t.nav.searchPlaceholder}
        class="relative block w-full min-w-0 bg-transparent text-sm leading-5 text-transparent caret-text placeholder:text-muted selection:bg-sun/30 focus:outline-none"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
      />
    </div>
    {#if viewport.compact && query}
      <button
        class="-my-2 -mr-2 grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted transition-colors hover:text-text"
        aria-label={t.nav.clearSearch}
        use:tooltip={t.nav.clearSearch}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => {
          query = '';
          inputEl?.focus();
        }}
        transition:fade={{ duration: 120 }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    {/if}
    <kbd class="hidden shrink-0 rounded border border-slate px-1.5 py-0.5 font-mono text-[0.65rem] text-muted sm:block">
      ⌘K
    </kbd>
  </div>
{/snippet}

<!-- Phones: the results span the screen; wider: they hang from the field. -->
{#snippet searchResults()}
  {#if open}
    <SearchOverlay
      hits={shownHits}
      total={hits.length}
      {activeIndex}
      query={searched}
      text={parsed.filter.text}
      filter={parsed.filter}
      {showResults}
      {sort}
      {summary}
      {suggestions}
      counts={suggestionCounts}
      initialScroll={resultsScroll}
      onscrolled={(top) => (resultsScroll = top)}
      onsort={setSort}
      onaddkey={addKey}
      onaccept={accept}
      onloadmore={showMore}
      onselect={choose}
    />
  {/if}
{/snippet}

<!-- Three columns: the equal-width sides keep the search centred and still
     while the actions on the right come and go. Positioned: on phones the
     drafts list spans this bar. Phones give the screen to the entry while
     writing: the editor covers the bar (dropped below the main stage), which
     keeps its place, so nothing behind the editor shifts as it comes and goes. -->
<header
  class="relative z-bar grid h-14 shrink-0 {app.editing ? 'max-sm:z-auto' : ''} grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b border-slate px-3 sm:grid-cols-[1fr_minmax(0,28rem)_1fr] sm:gap-4 sm:px-6"
  inert={viewport.compact && app.editing}
>
  <!-- Brand -->
  <div class="flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-text">
    <span class="grid h-6 w-6 place-items-center rounded-full border border-faint">
      <span class="h-1.5 w-1.5 rounded-full bg-muted"></span>
    </span>
    <span class="hidden sm:inline">{t.common.appName}</span>
  </div>

  <!-- Centered search (on phones it unfolds from an icon, below) -->
  <div class="min-w-0">
    {#if !viewport.compact}
      <div class="relative w-full">
        {@render searchField()}
        {@render searchResults()}
      </div>
    {/if}
  </div>

  <div class="flex items-center justify-end gap-1 sm:gap-4">
    <!-- Writing: saved drafts (only once there are any) and the "write" action.
         Hidden while the editor is open: it offers its own drafts menu. -->
    <!-- Search (phones) -->
    {#if viewport.compact}
      <button
        bind:this={searchButtonEl}
        class="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-slate hover:text-text"
        aria-label={t.nav.search}
        use:tooltip={{ label: t.nav.search, keys: ['⌘/Ctrl', 'K'] }}
        aria-expanded={searchExpanded}
        onclick={expandSearch}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
      </button>
    {/if}

    {#if !app.editing}
      {#if app.drafts.length > 0}
        <DraftsMenu compact />
      {/if}
      <WriteButton variant="header" />
    {/if}

    <!-- Statistics -->
    <button
      class="grid h-10 w-10 shrink-0 place-items-center rounded-lg sm:h-8 sm:w-8 text-muted transition-colors hover:bg-slate hover:text-text"
      aria-label={t.nav.statistics}
      use:tooltip={t.nav.statistics}
      onclick={() => (app.statsOpen = true)}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M7 16v-5"/><path d="M12 16V8"/><path d="M17 16v-3"/></svg>
    </button>

    <!-- Lock (encrypted diaries only) -->
    {#if app.encrypted}
      <button
        class="grid h-10 w-10 shrink-0 place-items-center rounded-lg sm:h-8 sm:w-8 text-muted transition-colors hover:bg-slate hover:text-text disabled:opacity-50"
        aria-label={t.nav.lockDiary}
        use:tooltip={t.nav.lockDiary}
        onclick={() => app.lock()}
        disabled={app.busy}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      </button>
    {/if}

    <!-- Settings (a dot while an update waits) -->
    <button
      class="relative grid h-10 w-10 shrink-0 place-items-center rounded-lg sm:h-8 sm:w-8 text-muted transition-colors hover:bg-slate hover:text-text"
      aria-label={updates.available ? t.nav.settingsUpdateAvailable : t.nav.settings}
      use:tooltip={updates.available ? t.nav.settingsUpdateAvailableHint : t.nav.settings}
      onclick={() => (app.settingsOpen = true)}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      {#if updates.available}
        <span class="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-sun ring-2 ring-ink sm:right-0.5 sm:top-0.5" aria-hidden="true"></span>
      {/if}
    </button>
  </div>

  <!-- Phones: the unfolded search, over the whole bar. -->
  {#if viewport.compact && searchExpanded}
    <div class="absolute inset-0 flex items-center gap-1 bg-ink pr-3 pl-1" in:reveal out:reveal>
      <button
        class="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-slate hover:text-text"
        aria-label={t.nav.closeSearch}
        use:tooltip={{ label: t.nav.closeSearch, keys: ['Esc'] }}
        onmousedown={(e) => e.preventDefault()}
        onclick={collapseSearch}
        in:fly|global={{ x: 8, duration: 360, delay: 90, easing: quintOut }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>
      </button>
      <div class="min-w-0 flex-1" in:fly|global={{ x: 24, duration: 420, delay: 40, easing: quintOut }}>
        {@render searchField()}
      </div>
    </div>
  {/if}
  <!-- Outside the unfolding layer: its clip and offset would catch the
       results, and folding it would hold them on screen. -->
  {#if viewport.compact}
    {@render searchResults()}
  {/if}
</header>
