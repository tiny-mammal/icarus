/**
 * The text formats the editor offers as buttons: the phone bar above the
 * keyboard and the desktop menu over a selection both render these lists.
 * Marks and blocks toggle with one press; headings pick a level from a menu.
 * Only formats that round-trip cleanly through Markdown belong here, since
 * Markdown is what ends up in the `.ics`.
 */
import type { Editor } from '@tiptap/core';

export type TextFormatId = 'bold' | 'italic' | 'strike' | 'bulletList' | 'orderedList' | 'blockquote';

export interface TextFormat {
  id: TextFormatId;
  /** Inline marks and block types sit in separate groups, headings between them. */
  group: 'inline' | 'block';
  /** TipTap's own shortcut for it, one chip per key. */
  keys: string[];
  /** Lucide-style 24×24 stroke paths. */
  icon: string[];
  isActive(editor: Editor): boolean;
  toggle(editor: Editor): void;
}

const MOD = '⌘/Ctrl';

export const TEXT_FORMATS: TextFormat[] = [
  {
    id: 'bold',
    group: 'inline',
    keys: [MOD, 'B'],
    icon: ['M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8'],
    isActive: (editor) => editor.isActive('bold'),
    toggle: (editor) => editor.chain().focus().toggleBold().run(),
  },
  {
    id: 'italic',
    group: 'inline',
    keys: [MOD, 'I'],
    icon: ['M19 4h-9', 'M14 20H5', 'M15 4 9 20'],
    isActive: (editor) => editor.isActive('italic'),
    toggle: (editor) => editor.chain().focus().toggleItalic().run(),
  },
  {
    id: 'strike',
    group: 'inline',
    keys: [MOD, '⇧', 'S'],
    icon: ['M16 4H9a3 3 0 0 0-2.83 4', 'M14 12a4 4 0 0 1 0 8H6', 'M4 12h16'],
    isActive: (editor) => editor.isActive('strike'),
    toggle: (editor) => editor.chain().focus().toggleStrike().run(),
  },
  {
    id: 'bulletList',
    group: 'block',
    keys: [MOD, '⇧', '8'],
    icon: ['M3 6h.01', 'M3 12h.01', 'M3 18h.01', 'M8 6h13', 'M8 12h13', 'M8 18h13'],
    isActive: (editor) => editor.isActive('bulletList'),
    toggle: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    group: 'block',
    keys: [MOD, '⇧', '7'],
    icon: ['M10 6h11', 'M10 12h11', 'M10 18h11', 'M4 6h1v4', 'M4 10h2', 'M6 18H4c0-1 2-2 2-3s-1-1.5-2-1'],
    isActive: (editor) => editor.isActive('orderedList'),
    toggle: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'blockquote',
    group: 'block',
    keys: [MOD, '⇧', 'B'],
    icon: ['M17 6H3', 'M21 12H8', 'M21 18H8', 'M3 12v6'],
    isActive: (editor) => editor.isActive('blockquote'),
    toggle: (editor) => editor.chain().focus().toggleBlockquote().run(),
  },
];

/** The block's heading level; 0 is normal text. */
export type HeadingLevel = 0 | 1 | 2 | 3;

export interface HeadingOption {
  level: HeadingLevel;
  icon: string[];
}

const HEADING_STROKES = ['M4 12h8', 'M4 18V6', 'M12 18V6'];

/** A heading of any level (also one deeper than offered, typed as `####`). */
export const HEADING_ICON = ['M6 12h12', 'M6 20V4', 'M18 20V4'];

/** The heading menu, normal text first. Levels beyond 3 stay readable but aren't offered. */
export const HEADING_OPTIONS: HeadingOption[] = [
  { level: 0, icon: ['M4 7V4h16v3', 'M9 20h6', 'M12 4v16'] },
  { level: 1, icon: [...HEADING_STROKES, 'm17 12 3-2v8'] },
  { level: 2, icon: [...HEADING_STROKES, 'M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1'] },
  {
    level: 3,
    icon: [...HEADING_STROKES, 'M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2', 'M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2'],
  },
];

/** Which formats apply at the current selection, and its heading level (any, for `heading`). */
export type ActiveFormats = Partial<Record<TextFormatId, boolean>> & { heading?: number };

export function activeFormats(editor: Editor): ActiveFormats {
  return {
    ...Object.fromEntries(TEXT_FORMATS.map((format) => [format.id, format.isActive(editor)])),
    heading: editor.isActive('heading') ? (editor.getAttributes('heading').level as number) : 0,
  };
}

export function setHeading(editor: Editor, level: HeadingLevel) {
  const chain = editor.chain().focus();
  if (level === 0) chain.setParagraph().run();
  else chain.setHeading({ level }).run();
}

export function toggleFormat(editor: Editor, id: TextFormatId) {
  TEXT_FORMATS.find((format) => format.id === id)?.toggle(editor);
}
