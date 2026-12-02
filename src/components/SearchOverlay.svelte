<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import type { DiaryEntry } from '../lib/types';
  import { queryTerms, snippetAround } from '../lib/highlight';
  import { longDayLabel } from '../lib/date';
  import {
    SORTS,
    entryLength,
    entryScore,
    type EntryFilter,
    type FilterKey,
    type Sort,
    type Suggestion,
    type Suggestions,
  } from '../lib/filters';
  import { app } from '../lib/store.svelte';
  import { dateFormat, fmt, formatNumber, t } from '../lib/i18n/index.svelte';
  import Highlight from './Highlight.svelte';

  let {
    hits,
    total,
    activeIndex,
    query,
    text,
    filter,
    showResults,
    sort,
    summary,
    suggestions,
    counts,
    initialScroll,
    onscrolled,
    onsort,
    onaddkey,
    onaccept,
    onloadmore,
    onselect,
  }: {
    hits: DiaryEntry[];
    total: number;
    /** Over the suggestions first, then the results. */
    activeIndex: number;
    /** The whole searched query, filters included. */
    query: string;
    /** Only the searched phrase, for highlighting. */
    text: string;
    filter: EntryFilter;
    showResults: boolean;
    sort: Sort;
    summary: string;
    suggestions: Suggestions | null;
    /** Entries each suggestion would leave (null when it doesn't filter). */
    counts: (number | null)[];
    /** Where the list was left when these results were last on screen. */
    initialScroll: number;
    onscrolled: (top: number) => void;
    onsort: (sort: Sort) => void;
    onaddkey: (key: FilterKey) => void;
    onaccept: (suggestion: Suggestion) => void;
    onloadmore: () => void;
    onselect: (entry: DiaryEntry) => void;
  } = $props();

  const terms = $derived(queryTerms(text));
  const offset = $derived(suggestions?.items.length ?? 0);
  // A result shows its length or score when the search is about it.
  const showLength = $derived(sort === 'longest' || sort === 'shortest' || !!filter.chars || !!filter.words);
  const showScore = $derived(sort === 'best' || sort === 'worst' || !!filter.score);
  const CHIP_KEYS = ['score', 'did', 'missed', 'in', 'chars', 'year', 'month', 'on'] as const;

  let listEl = $state<HTMLUListElement | null>(null);
  let sortOpen = $state(false);

  /** What a suggestion means, in the app's language. */
  function describe(s: Suggestion): string {
    const m = s.meaning;
    switch (m.kind) {
      case 'key':
        return t.search.keys[s.key];
      case 'hint':
        return t.search.hints[m.hint];
      case 'habit': {
        const message =
          m.state === 'done' ? t.search.habitDone : m.state === 'missed' ? t.search.habitMissed : t.search.habitUnmarked;
        return fmt(message, { habit: m.name });
      }
      case 'place':
        return m.name;
      case 'month':
        return dateFormat({ month: 'long' }).format(new Date(2000, m.month, 1));
      case 'weekday':
        // 1 January 2023 was a Sunday, day 0.
        return dateFormat({ weekday: 'long' }).format(new Date(2023, 0, 1 + m.day));
      case 'year':
        return '';
      case 'sort':
        return t.search.sorts[m.sort];
    }
  }

  /**
   * Load another batch while the rendered list is within a screen of its end,
   * so a fling never runs out of rows.
   */
  function loadMoreIfNeeded() {
    if (!listEl || hits.length >= total) return;
    const remaining = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
    if (remaining < listEl.clientHeight) onloadmore();
  }

  // A new query or order starts at the top.
  $effect(() => {
    void query;
    void sort;
    if (listEl) listEl.scrollTop = 0;
  });

  // Reopened results (after reading a hit) return to where they were left.
  onMount(() => {
    if (listEl) listEl.scrollTop = initialScroll;
  });

  // Keyboard navigation keeps the active row in view. Only on a change of
  // row: following the list's own growth would yank a scrolled list back up,
  // and reopening the list must not undo its restored scroll position.
  let lastActive = untrack(() => activeIndex);
  $effect(() => {
    if (activeIndex === lastActive) return;
    lastActive = activeIndex;
    requestAnimationFrame(() => {
      listEl
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' });
    });
  });

  // Also covers tall viewports where a batch has no scrollbar and therefore
  // cannot emit a scroll event to request the next one.
  $effect(() => {
    void hits.length;
    void total;
    requestAnimationFrame(loadMoreIfNeeded);
  });

  const keepFocus = (e: MouseEvent) => e.preventDefault();
</script>

<!-- Phones: spans the screen under the top bar; wider: hangs from the field. -->
<div
  data-search-results
  class="fixed inset-x-3 top-14 z-popover mt-2 flex max-h-[min(60vh,calc(var(--screen-h)-6rem))] flex-col overflow-hidden rounded-xl border border-slate bg-surface shadow-2xl shadow-black/50 sm:absolute sm:inset-x-auto sm:left-1/2 sm:top-full sm:w-full sm:[transform:translateX(-50%)]"
  transition:fly={{ y: -6, duration: 150 }}
>
  {#if showResults}
    <div class="relative flex shrink-0 items-center gap-3 border-b border-slate py-1 pl-4 pr-1.5 text-[0.7rem] text-muted">
      <span class="min-w-0 flex-1 truncate">
        <span class="font-medium text-text">{fmt(t.nav.results, { count: total })}</span>
        {#if summary}<span class="ml-1.5 max-sm:hidden">{summary}</span>{/if}
      </span>
      <button
        class="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 transition-colors hover:bg-slate hover:text-text sm:h-7
          {sortOpen ? 'bg-slate text-text' : ''}"
        aria-label={fmt(t.search.sortResults, { sort: t.search.sorts[sort] })}
        aria-haspopup="menu"
        aria-expanded={sortOpen}
        onmousedown={keepFocus}
        onclick={() => (sortOpen = !sortOpen)}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/></svg>
        {t.search.sorts[sort]}
      </button>
      {#if sortOpen}
        <div
          class="absolute right-1.5 top-full z-10 mt-1 grid min-w-52 rounded-lg border border-slate bg-surface p-1 shadow-xl shadow-black/50"
          role="menu"
          transition:fly={{ y: -4, duration: 120 }}
        >
          {#each SORTS as option (option)}
            <button
              class="flex items-center justify-between gap-4 rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate sm:py-1.5
                {option === sort ? 'text-sun' : 'text-text'}"
              role="menuitemradio"
              aria-checked={option === sort}
              onmousedown={keepFocus}
              onclick={() => {
                sortOpen = false;
                onsort(option);
              }}
            >
              {t.search.sorts[option]}
              <code class="font-mono text-[0.65rem] text-muted">sort:{option}</code>
            </button>
          {/each}
        </div>
      {/if}
    </div>
    <!-- One tap starts a filter: typing ":" is slow on a phone keyboard. -->
    <div class="flex shrink-0 gap-1.5 overflow-x-auto border-b border-slate px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label={t.search.addFilter}>
      {#each CHIP_KEYS as key (key)}
        <button
          class="flex h-7 shrink-0 items-center gap-1 rounded-full border border-slate px-2.5 text-[0.7rem] text-muted transition-colors hover:border-faint hover:text-text"
          onmousedown={keepFocus}
          onclick={() => onaddkey(key)}
        >
          {t.search.chips[key]}
          <code class="font-mono text-[0.65rem] text-sun">{key}:</code>
        </button>
      {/each}
    </div>
  {/if}

  <!-- Rows are inset pills, so a scrollbar never cuts one off square, and the
       scrollbar keeps clear of the panel's rounded corners. -->
  <ul
    bind:this={listEl}
    class="min-h-0 overflow-y-auto overscroll-contain p-1 [&::-webkit-scrollbar-track]:my-2"
    onscroll={() => {
      onscrolled(listEl?.scrollTop ?? 0);
      loadMoreIfNeeded();
    }}
  >
    {#if suggestions}
      {#if !showResults}
        <li class="px-3 pb-1 pt-2 text-[0.7rem] text-muted">{t.search.startHint}</li>
      {/if}
      {#each suggestions.items as s, i (s.key + ':' + s.value)}
        {@const count = counts[i]}
        {@const label = describe(s)}
        <li>
          <button
            class="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs transition-colors sm:py-2
              {i === activeIndex ? 'bg-slate' : 'hover:bg-slate-soft'}"
            data-active={i === activeIndex}
            onmousedown={keepFocus}
            onclick={() => onaccept(s)}
          >
            <code class="font-mono text-[0.7rem] text-muted">{s.key}:<span class="text-sun">{s.value}</span></code>
            <span class="truncate text-muted">{label}</span>
            {#if count !== null && count !== undefined}
              <span class="tabular-nums text-muted {count === 0 ? 'opacity-50' : ''}" title={fmt(t.search.wouldLeave, { count })}>
                {formatNumber(count)}
              </span>
            {/if}
          </button>
        </li>
      {/each}
      {#if showResults}
        <li class="mx-3 my-1 border-t border-slate" role="separator"></li>
      {/if}
    {/if}

    {#if showResults}
      {#if hits.length === 0}
        <li class="px-4 py-6 text-center text-sm text-muted">{t.nav.noMatchingEntries}</li>
      {/if}
      {#each hits as entry, n (entry.uid)}
        {@const i = n + offset}
        {@const score = showScore ? entryScore(entry, app.tracker) : undefined}
        <li>
          <button
            class="flex w-full gap-3 rounded-lg px-3 py-3 text-left transition-colors sm:py-2.5
              {i === activeIndex ? 'bg-slate' : 'hover:bg-slate-soft'}"
            data-active={i === activeIndex}
            onmousedown={keepFocus}
            onclick={() => onselect(entry)}
          >
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                <span class="line-clamp-2 min-w-0 break-words text-sm font-medium text-text [overflow-wrap:anywhere]">
                  <Highlight text={snippetAround(entry.title.trim() || t.common.untitled, terms, 36)} {terms} />
                </span>
                <span class="shrink-0 text-[0.7rem] text-muted max-sm:order-first">{longDayLabel(entry.date, app.dateFormat)}</span>
              </span>
              {#if entry.location}
                <span class="line-clamp-2 break-words text-xs text-muted [overflow-wrap:anywhere]">
                  <Highlight text={snippetAround(entry.location, terms, 36)} {terms} />
                </span>
              {/if}
              {#if entry.content}
                <span class="line-clamp-2 break-words text-xs text-muted [overflow-wrap:anywhere]">
                  <Highlight text={snippetAround(entry.content, terms, 36)} {terms} />
                </span>
              {/if}
            </span>
            {#if showLength || score !== undefined}
              <span class="flex shrink-0 flex-col items-end gap-1 pt-0.5 text-[0.7rem] tabular-nums text-muted">
                {#if score !== undefined}
                  <span
                    class="grid h-5 min-w-6 place-items-center rounded border border-sun/40 bg-sun/10 px-1 font-semibold text-sun"
                    title={fmt(t.search.dayScore, { score })}
                  >{score}</span>
                {/if}
                {#if showLength}
                  <span class="text-sun">
                    {filter.words && !filter.chars
                      ? fmt(t.common.words, { count: entryLength(entry).words })
                      : fmt(t.editor.chars, { count: entryLength(entry).chars })}
                  </span>
                {/if}
              </span>
            {/if}
          </button>
        </li>
      {/each}
      {#if hits.length < total}
        <li class="px-4 py-2 text-center text-[0.7rem] text-muted">
          {fmt(t.nav.showingResults, { shown: hits.length, count: total })}
        </li>
      {/if}
    {/if}
  </ul>

  {#if suggestions?.completing && showResults}
    <div class="hidden shrink-0 border-t border-slate px-4 py-1.5 text-[0.65rem] text-muted sm:block">
      {t.search.completeHint}
    </div>
  {/if}
</div>
