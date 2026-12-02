<script lang="ts">
  /**
   * A Notion-style WYSIWYG editor. The source of truth is still Markdown (so it
   * round-trips cleanly to the `.ics` DESCRIPTION), but the user never sees the
   * raw syntax: typing `# `, `**bold**`, `- `, `> `, etc. formats live as you
   * type. TipTap (ProseMirror) does the editing; `tiptap-markdown` parses the
   * incoming Markdown and serialises it back out on every change.
   *
   * Spell check is our own (see `spellcheck.ts`), so it looks the same on every
   * platform: the native one is disabled here and `Spellcheck` paints the
   * underlines instead.
   */
  import { Editor, posToDOMRect } from '@tiptap/core';
  import { EditorState } from '@tiptap/pm/state';
  import StarterKit from '@tiptap/starter-kit';
  import Placeholder from '@tiptap/extension-placeholder';
  import ListKeymap from '@tiptap/extension-list-keymap';
  import { Markdown } from 'tiptap-markdown';
  import { app } from '../lib/store.svelte';
  import { i18n } from '../lib/i18n/index.svelte';
  import { ensureSpellchecker, ignoreWord, matchCase, suggest } from '../lib/spellcheck';
  import {
    Spellcheck,
    refreshSpellcheck,
    type SpellHit,
  } from '../lib/spellcheck-extension';
  import SpellMenu from './SpellMenu.svelte';
  import FormatBar from './FormatBar.svelte';
  import {
    activeFormats,
    setHeading,
    toggleFormat,
    type ActiveFormats,
    type HeadingLevel,
    type TextFormatId,
  } from '../lib/text-format';
  import { viewport } from '../lib/viewport.svelte';
  import { portal } from '../lib/actions';
  import { countVisible, indexAfterVisible } from '../lib/caret';

  let {
    value = $bindable(''),
    placeholder = '',
    class: className = '',
    focusAt = null,
    canUndo = $bindable(false),
    canRedo = $bindable(false),
    formats = $bindable({}),
    focused = $bindable(false),
  }: {
    value?: string;
    placeholder?: string;
    class?: string;
    /**
     * Where to put the caret once the editor is up: after the n-th visible
     * character (where the user tapped while reading, see `caret.ts`), at the
     * end of the text, or nowhere.
     */
    focusAt?: number | 'end' | null;
    /** Whether the body's history has a step to undo / redo (read-only). */
    canUndo?: boolean;
    canRedo?: boolean;
    /** Which text formats apply at the caret (read-only). */
    formats?: ActiveFormats;
    /** Whether the body has focus, i.e. the user is typing in it (read-only). */
    focused?: boolean;
  } = $props();

  // For the editor's own undo / redo buttons. They leave focus where it was,
  // so tapping them doesn't pop the on-screen keyboard open or closed.
  export function undo() {
    editor?.commands.undo();
  }
  export function redo() {
    editor?.commands.redo();
  }

  /** Toggle a text format at the selection, for the editor's format bar. */
  export function format(id: TextFormatId) {
    if (editor) toggleFormat(editor, id);
  }
  /** Turn the current block into a heading of `level` (0: normal text). */
  export function heading(level: HeadingLevel) {
    if (editor) setHeading(editor, level);
  }

  function syncState(current: Editor) {
    canUndo = current.can().undo();
    canRedo = current.can().redo();
    formats = activeFormats(current);
    placeSelectionMenu(current);
  }

  // Desktop: a format menu floats over a text selection, once the mouse lets
  // go of it. Phones get a bar above the keyboard instead (`EntryEditor`),
  // which doesn't fight the system's own copy / paste menu.
  let selecting = false;
  let selectionMenu = $state<{ x: number; top: number; bottom: number } | null>(null);

  function placeSelectionMenu(current: Editor) {
    const { view, state } = current;
    if (viewport.compact || selecting || state.selection.empty || !view.hasFocus()) {
      selectionMenu = null;
      return;
    }
    const rect = posToDOMRect(view, state.selection.from, state.selection.to);
    selectionMenu = { x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom };
  }

  // Centred above the selection, kept inside the viewport, and below it when
  // there is no room above. Measured once rendered, like `SpellMenu`.
  let selectionMenuEl = $state<HTMLDivElement>();
  let selectionMenuPos = $state<{ left: number; top: number } | null>(null);
  $effect(() => {
    const anchor = selectionMenu;
    if (!anchor || !selectionMenuEl) {
      selectionMenuPos = null;
      return;
    }
    const { offsetWidth: width, offsetHeight: height } = selectionMenuEl;
    const gap = 8;
    const above = anchor.top - gap - height;
    selectionMenuPos = {
      left: Math.max(gap, Math.min(anchor.x - width / 2, window.innerWidth - width - gap)),
      top: above >= gap ? above : anchor.bottom + gap,
    };
  });

  let editor = $state<Editor>();
  let menu = $state<{ hit: SpellHit; suggestions: string[] } | null>(null);

  // The Markdown the editor currently represents. Used to tell our own changes
  // (typing) apart from external ones (opening a draft, reset after commit) so
  // we never feed the editor back its own output — which would jump the cursor.
  let lastValue = value;

  /** Document position right after the n-th visible character, if it exists. */
  function positionAfterVisible(current: Editor, n: number): number | null {
    let remaining = n;
    let found: number | null = null;
    current.state.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (!node.isText || !node.text) return true;
      const count = countVisible(node.text);
      if (count >= remaining) {
        found = pos + (indexAfterVisible(node.text, remaining) ?? 0);
      } else {
        remaining -= count;
      }
      return false;
    });
    return found;
  }

  function openMenu(hit: SpellHit) {
    menu = { hit, suggestions: suggest(hit.word) };
  }

  function editorHost(node: HTMLElement) {
    editor = new Editor({
      element: node,
      content: value,
      extensions: [
        StarterKit,
        Markdown.configure({
          html: false,
          tightLists: true,
          bulletListMarker: '-',
          linkify: true,
          breaks: true,
          transformPastedText: true,
        }),
        Placeholder.configure({ placeholder }),
        // Smart list editing: Backspace on an empty item lifts it back out to a
        // normal paragraph (natural position) instead of just dropping the marker.
        ListKeymap,
        Spellcheck.configure({
          enabled: () => app.spellcheck,
          onHit: openMenu,
        }),
      ],
      editorProps: {
        attributes: {
          class: 'markdown min-h-full focus:outline-none',
          // Native checking stays off: ours is the only underline.
          spellcheck: 'false',
          lang: app.spellLocales[0] ?? i18n.locale,
        },
      },
      onUpdate: ({ editor }) => {
        lastValue = editor.storage.markdown.getMarkdown();
        value = lastValue;
      },
      onTransaction: ({ editor }) => syncState(editor),
      onFocus: ({ editor }) => {
        focused = true;
        placeSelectionMenu(editor);
      },
      onBlur: () => {
        focused = false;
        selectionMenu = null;
      },
    });

    const startSelecting = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      selecting = true;
      selectionMenu = null;
    };
    const stopSelecting = () => {
      if (!selecting) return;
      selecting = false;
      if (editor) placeSelectionMenu(editor);
    };
    // The menu stays with the text as the page scrolls.
    const follow = () => {
      if (selectionMenu && editor) placeSelectionMenu(editor);
    };
    node.addEventListener('pointerdown', startSelecting);
    window.addEventListener('pointerup', stopSelecting);
    window.addEventListener('scroll', follow, { capture: true, passive: true });

    const initialFocus = focusAt;
    if (initialFocus) {
      requestAnimationFrame(() => {
        if (!editor) return;
        const pos = initialFocus === 'end' ? null : positionAfterVisible(editor, initialFocus);
        editor.commands.focus(pos ?? 'end', { scrollIntoView: true });
      });
    }

    return {
      destroy() {
        node.removeEventListener('pointerdown', startSelecting);
        window.removeEventListener('pointerup', stopSelecting);
        window.removeEventListener('scroll', follow, { capture: true });
        editor?.destroy();
        editor = undefined;
      },
    };
  }

  // Push external value changes into the editor (draft opened, editor reset),
  // but skip our own edits — `lastValue` already matches those.
  $effect(() => {
    const incoming = value;
    if (!editor || incoming === lastValue) return;
    lastValue = incoming;
    editor.commands.setContent(incoming, false);
    // A different text (another draft, a fresh entry) starts its own history:
    // undoing must never bring back the previous one's words.
    const { doc, plugins } = editor.state;
    editor.view.updateState(EditorState.create({ doc, plugins }));
    syncState(editor);
    if (app.spellcheck) refreshSpellcheck(editor);
  });

  // Load the dictionary on demand and (re)paint the underlines when it arrives,
  // the preference flips or the personal dictionary changes (a word added here,
  // or added/removed in Settings). Nothing is underlined before it loads.
  $effect(() => {
    const enabled = app.spellcheck;
    const locales = app.spellLocales;
    void app.spellWords;
    const current = editor;
    if (!current) return;

    let cancelled = false;
    if (enabled) {
      void ensureSpellchecker(locales).then(() => {
        if (!cancelled && editor) refreshSpellcheck(editor);
      });
    } else {
      refreshSpellcheck(current);
    }
    return () => {
      cancelled = true;
    };
  });

  /** Replace the flagged word with a suggestion, keeping its capitalisation. */
  function pick(suggestion: string) {
    if (!menu || !editor) return;
    const { from, to, word } = menu.hit;
    editor.view.dispatch(
      editor.state.tr.insertText(matchCase(word, suggestion), from, to),
    );
    closeMenu();
  }

  function addToDictionary() {
    if (!menu) return;
    app.addSpellWord(menu.hit.word, true);
    closeMenu();
  }

  function ignore() {
    if (!menu) return;
    ignoreWord(menu.hit.word);
    if (editor) refreshSpellcheck(editor);
    closeMenu();
  }

  function closeMenu() {
    menu = null;
    editor?.view.focus();
  }
</script>

<div use:editorHost class={className}></div>

{#if selectionMenu && !menu}
  <!-- Its corners follow the buttons' (radius + padding + border), so they nest evenly.
    Out of the pane's stacking context, so it and its heading menu clear the top bar. -->
  <div
    use:portal
    bind:this={selectionMenuEl}
    class="fixed z-popover rounded-[calc(var(--radius-lg)+0.25rem+1px)] border border-slate bg-surface p-1 shadow-2xl shadow-black/50 {selectionMenuPos
      ? ''
      : 'invisible'}"
    style="left: {selectionMenuPos?.left ?? 0}px; top: {selectionMenuPos?.top ?? 0}px;"
  >
    <FormatBar active={formats} onToggle={format} onHeading={heading} />
  </div>
{/if}

{#if menu}
  <SpellMenu
    x={menu.hit.x}
    y={menu.hit.y}
    word={menu.hit.word}
    suggestions={menu.suggestions}
    onPick={pick}
    onAdd={addToDictionary}
    onIgnore={ignore}
    onClose={closeMenu}
  />
{/if}
