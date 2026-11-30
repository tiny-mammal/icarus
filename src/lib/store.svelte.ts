/**
 * Global application state, built on Svelte 5 runes. A single instance (`app`)
 * is shared across components. It owns the entries, the current view, the
 * calendar position, and all the side-effecting actions (load / commit /
 * import / export / lock) — each of which keeps the in-memory model and the
 * vault (the app's private files, or IndexedDB in the browser) in sync.
 */
import type {
  Diary,
  DiaryEntry,
  DayScore,
  HabitMark,
  Tracker,
  UnmarkedDays,
  StoredDraft,
  Toast,
  ToastAction,
  ToastLevel,
} from './types';
import { generateUid, parseIcs, serializeIcs } from './ical';
import { nextPaint } from './paint';
import * as tracking from './tracker';
import { createWriteQueue } from './write-queue';
import {
  createDraftPersistenceQueue,
  findEntryDraft,
  loadDrafts,
  persistDrafts,
  upsertDraft,
} from './drafts';
import { APP_VAULT, isDiaryFileName, storage, type UnlockSecret, type VaultRef } from './storage';
import { BackupExistsError, VaultLockedError } from './storage/errors';
import {
  PRIVATE_ITEMS,
  type StorageKind,
} from './storage/types';
import {
  CorruptVaultError,
  WrongSecretError,
  changePassword,
  createVaultKeys,
  encryptionSupported,
  isEncryptedVault,
  masterBytes,
  replaceRecoveryKey,
  type VaultKeys,
} from './crypto/vault';
import { BiometricError, biometric } from './biometric.svelte';
import {
  getSavedWeekStart,
  getSavedDateFormat,
  setSavedDateFormat,
  setSavedWeekStart,
  getSavedSpellcheck,
  setSavedSpellcheck,
  getSavedLanguage,
  setSavedLanguage,
  getSavedSpellLanguages,
  setSavedSpellLanguages,
  getSavedSpellWords,
  setSavedSpellWords,
  getSavedAutoLock,
  setSavedAutoLock,
  getSavedLockWhenHidden,
  setSavedLockWhenHidden,
  getSavedLengthCount,
  setSavedLengthCount,
  getSavedSearchOrder,
  setSavedSearchOrder,
  type SearchOrder,
  getSavedCountHidesWhileTyping,
  setSavedCountHidesWhileTyping,
  getSavedTrackerHaptics,
  setSavedTrackerHaptics,
  type AutoLockMinutes,
  type LengthCount,
  type WeekStart,
  type DateFormat,
} from './config';
import { resetSearch, warmSearch } from './search';
import { addMonths, adjacentKey, dateKey, keyToDate, startOfMonth } from './date';
import { addUserWord, removeUserWord, setUserWords } from './spellcheck';
import { addressLocale, fmt, i18n, systemLocale, t } from './i18n/index.svelte';
import { LOCALES, type Locale } from './i18n/locales';
import { updates } from './updates.svelte';
import { randomId } from './random';
import { devError } from './log';

type View = 'welcome' | 'locked' | 'main';

/** What to tell the user about an encrypted diary that could not be read. */
function corruptVaultMessage(err: CorruptVaultError): string {
  return err.newerVersion ? t.privacy.newerVersionDiary : t.privacy.corruptDiary;
}

/** Outcome of a password-gated action, so dialogs can show the right message. */
export type SecretResult = 'ok' | 'wrong-secret' | 'failed';
/** How a biometric unlock (or turning it on) ended; `lockout` is too many tries. */
export type BiometricResult = 'ok' | 'cancelled' | 'lockout' | 'failed';

function biometricFailure(caller: string, err: unknown): BiometricResult {
  if (err instanceof BiometricError && (err.code === 'cancelled' || err.code === 'lockout')) return err.code;
  devError(`${caller}: the biometric check failed`, err);
  return 'failed';
}

/** Rewrapped keys waiting for the user to confirm they saved a recovery key. */
type PendingKeys =
  | { kind: 'enable'; keys: VaultKeys }
  | { kind: 'recovery'; keys: VaultKeys };

export type BackupFormat = 'encrypted' | 'plain';

/**
 * A new or imported diary waiting for the user to choose whether to protect
 * it. Nothing is written until they choose, so a diary meant to be encrypted
 * never touches the disk in plain text.
 */
export interface PendingDiary {
  ref: VaultRef;
  text: string;
  source: 'new' | 'import';
  /**
   * The user agreed to replace a saved diary: its private items (drafts,
   * dictionary) go with it once this one is written.
   */
  replaces?: boolean;
}

/** Work in progress waiting outside the editor (see `parkedDraft`). */
export interface ParkedDraft {
  /** Its persisted draft, if it has been saved yet. */
  id: string | null;
  /** Revising a committed entry rather than writing a new one. */
  revision: boolean;
  title: string;
  location: string;
  content: string;
  dateKey: string;
}

/** The reading state behind the editor, restored when it closes. */
interface ReadingView {
  selectedKey: string | null;
  currentMonth: Date;
  readingUid: string | null;
  searchHighlight: string;
}

function groupByDay(entries: DiaryEntry[]): Map<string, DiaryEntry[]> {
  const map = new Map<string, DiaryEntry[]>();
  for (const e of entries) {
    const key = dateKey(e.date);
    const bucket = map.get(key);
    if (bucket) bucket.push(e);
    else map.set(key, [e]);
  }
  return map;
}

/** Spell-check languages with the app language first, then in menu order. */
function orderSpellLanguages(languages: readonly Locale[], appLocale: Locale): Locale[] {
  const rank = (locale: Locale) => (locale === appLocale ? -1 : LOCALES.indexOf(locale));
  return [...new Set(languages)].sort((a, b) => rank(a) - rank(b));
}

let toastSeq = 0;

class AppStore {
  // --- core reactive state ------------------------------------------------
  // Raw: entries are replaced, never mutated, and years of them are too many
  // to wrap in deep proxies.
  entries = $state.raw<DiaryEntry[]>([]);
  /** Day scores, habits and their marks. Raw like `entries`: replaced, never mutated. */
  tracker = $state.raw<Tracker>(tracking.EMPTY_TRACKER);
  /** The rest of the open `.ics` file, written back untouched on every save. */
  private diaryExtra: string | undefined;
  /** Where the open diary lives (null while on the welcome or lock screen). */
  vault = $state<VaultRef | null>(null);
  /** Which backend this session runs on — drives platform-aware UI copy. */
  readonly storageKind: StorageKind = storage.kind;
  view = $state<View>('welcome');
  ready = $state(false); // finished the initial boot check

  // --- encryption ---------------------------------------------------------
  /** Whether this context can encrypt at all (secure contexts only). */
  readonly encryptionSupported = encryptionSupported();
  /** The open diary is encrypted (and therefore unlocked). */
  encrypted = $state(false);
  /** The encrypted diary waiting on the lock screen. */
  lockedVault = $state<VaultRef | null>(null);
  /**
   * The diary was just locked in front of the user (by them or the idle
   * timer), so the lock screen does not ask for biometrics on its own. A lock
   * while hidden does not count: coming back should ask.
   */
  lockedOnRequest = $state(false);
  /** Minutes of inactivity before locking (0 = never). User preference. */
  autoLockMinutes = $state<AutoLockMinutes>(15);
  /** Lock as soon as the window is hidden. User preference. */
  lockWhenHidden = $state(false);
  encryptionSetupOpen = $state(false);
  /** Bumped on every open, so each run of the setup starts from a fresh state. */
  encryptionSetupRun = $state(0);
  exportOpen = $state(false);
  privacyDialog = $state<'password' | 'recovery' | 'disable' | null>(null);
  /** A new or imported diary waiting on the protection choice. */
  pendingDiary = $state<PendingDiary | null>(null);
  /** A new or imported diary waiting for consent to replace the saved one. */
  replaceRequest = $state<PendingDiary | null>(null);
  // Keys that are only written once the user confirms the recovery key.
  private pendingKeys: PendingKeys | null = null;

  /** `YYYY-MM-DD` of the day pane currently open on the right (or null). */
  selectedKey = $state<string | null>(null);
  currentMonth = $state<Date>(startOfMonth(new Date()));

  /** When a day pane is opened from a search hit, the term(s) to highlight. */
  searchHighlight = $state('');
  /**
   * UID of the entry being read on the open day; null (or a UID no longer on
   * that day) reads its first entry.
   */
  readingUid = $state<string | null>(null);

  /**
   * Whether the day pane shows the editor (writing a new entry or revising
   * one) instead of the reader. Reading and writing share that one surface.
   */
  editing = $state(false);
  settingsOpen = $state(false);
  /** Phones: the calendar sheet over the entry feed. */
  calendarOpen = $state(false);
  statsOpen = $state(false);
  /** Temporary: the dialog that brings old hand-written scores in (see legacy-scores.ts). */
  legacyScoresOpen = $state(false);
  busy = $state(false);
  toasts = $state<Toast[]>([]);

  /** First day of the calendar week (0 = Sunday, 1 = Monday). User preference. */
  weekStart = $state<WeekStart>(1);

  /** How day labels are written (system locale by default). User preference. */
  dateFormat = $state<DateFormat>('auto');
  /** Which end of the diary a new search starts from. */
  searchOrder = $state<SearchOrder>('newest');

  /** The chosen app language; `null` follows the system. User preference. */
  language = $state<Locale | null>(null);

  /** Underline misspellings in the writing fields. User preference. */
  spellcheck = $state(true);

  /** The spell-check language; `null` follows the app language. User preference. */
  spellLanguages = $state<Locale[] | null>(null);
  /** The dictionary spell check uses. */
  spellLocales = $derived<Locale[]>(
    this.spellcheck ? orderSpellLanguages(this.spellLanguages ?? [i18n.locale], i18n.locale) : [],
  );

  /** What the editor's length count shows. User preference. */
  lengthCount = $state<LengthCount>('both');

  /** The length count fades out while typing and returns on a pause. User preference. */
  countHidesWhileTyping = $state(true);

  /** A short haptic tick for scores and habits. User preference. */
  trackerHaptics = $state(true);

  /**
   * Wide screens: the day pane fills the window, text centred. Lasts while
   * the pane stays open (across days, reading and writing) and resets when
   * it closes, so the next quick look at a day opens at the side again.
   */
  paneExpanded = $state(false);

  /** Personal spell-check dictionary (words added from the editor menu). */
  spellWords = $state<string[]>([]);

  // --- draft editor state -------------------------------------------------
  // The live contents of the editor. Kept here (not in the component) so
  // it can be autosaved and swapped between drafts from one place.
  draftId = $state<string | null>(null); // null = a fresh, unsaved draft
  // True once the editor's work is in the persisted drafts list, so the editor
  // can say so: seeing it saved is what makes closing feel safe. It stays true
  // while the next autosave is pending (under a second; leaving flushes it).
  draftSaved = $state(false);
  // When set, the editor is revising this existing committed entry in place
  // (preserving its UID) rather than creating a new one.
  editingUid = $state<string | null>(null);
  draftTitle = $state('');
  draftLocation = $state('');
  draftContent = $state('');
  draftDateKey = $state(dateKey(new Date()));
  // What was on screen when the editor opened, so closing it goes back there.
  private editorOrigin: ReadingView | null = null;

  /** All persisted drafts, newest first. */
  drafts = $state<StoredDraft[]>([]);
  /** Id of the draft awaiting delete confirmation (null = dialog closed). */
  confirmDeleteId = $state<string | null>(null);
  /** UID of the committed entry awaiting delete confirmation (null = closed). */
  confirmDeleteUid = $state<string | null>(null);

  // Debounce handle for autosave (plain field — not reactive).
  private draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
  // Keep writes ordered so an older, slower save cannot win a race.
  private persistDraftList = createDraftPersistenceQueue(persistDrafts);

  // --- derived ------------------------------------------------------------
  entriesByDay = $derived.by(() => groupByDay(this.entries));

  selectedEntries = $derived.by<DiaryEntry[]>(() =>
    this.selectedKey ? (this.entriesByDay.get(this.selectedKey) ?? []) : [],
  );

  /** Position of the entry being read among `selectedEntries`. */
  readingIndex = $derived(
    Math.max(0, this.selectedEntries.findIndex((e) => e.uid === this.readingUid)),
  );
  readingEntry = $derived<DiaryEntry | null>(this.selectedEntries[this.readingIndex] ?? null);

  /** Every day that holds an entry, ascending (`YYYY-MM-DD` sorts naturally). */
  dayKeys = $derived.by<string[]>(() => [...this.entriesByDay.keys()].sort());

  /** Nearest days with entries before/after the open day (null at the ends). */
  prevDayKey = $derived.by<string | null>(() =>
    this.selectedKey ? adjacentKey(this.dayKeys, this.selectedKey, -1) : null,
  );
  nextDayKey = $derived.by<string | null>(() =>
    this.selectedKey ? adjacentKey(this.dayKeys, this.selectedKey, 1) : null,
  );

  // --- boot ---------------------------------------------------------------
  /** Reopen the saved diary, else show Welcome. */
  async init(): Promise<void> {
    // The first screen waits for its language, so it never flashes English.
    const language = this.loadLanguage();
    void this.loadDraftsFromDisk();
    void this.loadWeekStart();
    void this.loadDateFormat();
    void this.loadSearchOrder();
    void this.loadSpellcheck();
    void this.loadCountPreferences();
    void this.loadTrackerHaptics();
    void this.loadSpellWords();
    void this.loadLockPreferences();
    try {
      const saved = await storage.getRememberedVault();
      if (saved && (await storage.vaultExists(saved))) {
        const ok = await this.loadVault(saved);
        // An encrypted vault stops at the lock screen instead.
        if (ok || this.view === 'locked') return;
      }
    } catch (err) {
      // Welcome still offers import; replacing a saved diary asks first.
      devError('init: failed to restore the saved vault', err);
      this.toast('error', t.app.couldNotOpenSavedDiary);
    } finally {
      await language;
      this.ready = true;
    }
    this.view = 'welcome';
  }

  // --- vault loading ------------------------------------------------------
  /** Read and show the saved diary at `ref`, or its lock screen. */
  async loadVault(ref: VaultRef): Promise<boolean> {
    this.busy = true;
    try {
      const text = await storage.readVault(ref);
      return await this.adoptVault(ref, text, false);
    } catch (err) {
      if (err instanceof VaultLockedError) {
        await this.showLockScreen(ref);
        return false;
      }
      devError('loadVault: could not open the diary', err);
      this.toast('error', err instanceof CorruptVaultError ? corruptVaultMessage(err) : t.app.couldNotOpenDiary);
      return false;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Replace the in-memory diary with the parsed contents of `text` and make
   * `ref` the current vault. `save` writes a new or imported diary to storage
   * first; a diary read from storage is shown as it is.
   */
  private async adoptVault(
    ref: VaultRef,
    text: string,
    save: boolean,
    replaces = false,
  ): Promise<boolean> {
    if (isEncryptedVault(text)) return this.adoptEncryptedFile(ref, text, replaces);
    const res = parseIcs(text);
    if (!res.ok) {
      this.toast('error', fmt(t.app.couldNotReadFile, { error: res.error }));
      return false;
    }
    if (save) {
      try {
        await storage.writeVault(ref, serializeIcs(res));
      } catch (err) {
        devError('adoptVault: could not save the diary', err);
        this.toast('error', t.app.couldNotSaveDiary);
        return false;
      }
    }
    if (save && replaces) await this.eraseReplacedItems();
    await this.enterVault(ref, res);
    return true;
  }

  /** The open diary, as it is written to storage. */
  private get diary(): Diary {
    return { entries: this.entries, tracker: this.tracker, extra: this.diaryExtra };
  }

  /** Show `diary` as the diary at `ref`, which is already persisted. */
  private async enterVault(ref: VaultRef, { entries, tracker, extra }: Diary): Promise<void> {
    this.cancelDraftSave();
    this.resetEditor();
    this.entries = entries;
    this.tracker = tracker ?? tracking.EMPTY_TRACKER;
    this.diaryExtra = extra;
    this.unsavedDiary = false;
    this.vault = ref;
    this.lockedVault = null;
    storage.encryption.keepSessionFor(ref);
    this.encrypted = storage.encryption.isUnlocked(ref);
    warmSearch(entries);
    this.view = 'main';
    this.ready = true;
    await this.loadVaultState();
  }

  /**
   * Offer the protection choice for a new or imported plain diary before
   * anything is written. Encrypted files go straight to the lock screen, and
   * an encrypted browser diary keeps protecting whatever replaces it.
   */
  private async proposeDiary(
    ref: VaultRef,
    text: string,
    source: PendingDiary['source'],
    replaces = false,
  ): Promise<void> {
    if (!replaces && (await storage.vaultExists(ref))) {
      this.settingsOpen = false;
      this.replaceRequest = { ref, text, source };
      return;
    }
    if (isEncryptedVault(text) || storage.encryption.isUnlocked(ref)) {
      await this.adoptVault(ref, text, true, replaces);
      return;
    }
    const res = parseIcs(text);
    if (!res.ok) {
      this.toast('error', fmt(t.app.couldNotReadFile, { error: res.error }));
      return;
    }
    this.settingsOpen = false;
    this.pendingDiary = { ref, text, source, replaces };
    this.openEncryptionSetup();
  }

  /** The user chose not to protect the pending diary: save it as plain `.ics`. */
  async keepPendingDiaryPlain(): Promise<boolean> {
    const diary = this.pendingDiary;
    if (!diary) return false;
    this.busy = true;
    try {
      if (!(await this.adoptVault(diary.ref, diary.text, true, diary.replaces))) return false;
      this.pendingDiary = null;
      this.encryptionSetupOpen = false;
      return true;
    } finally {
      this.busy = false;
    }
  }

  /** Open the password setup (for the pending diary, or else the open one). */
  openEncryptionSetup(): void {
    this.settingsOpen = false;
    this.encryptionSetupRun++;
    this.encryptionSetupOpen = true;
  }

  /** Close the protection choice without creating or importing anything. */
  cancelPendingDiary(): void {
    this.pendingDiary = null;
    this.pendingKeys = null;
    this.encryptionSetupOpen = false;
  }

  /** Start an empty diary. */
  async startNewDiary(): Promise<void> {
    try {
      await this.proposeDiary(APP_VAULT, serializeIcs({ entries: [] }), 'new');
    } catch (err) {
      devError('startNewDiary: could not reach the diary storage', err);
      this.toast('error', t.app.couldNotCreateDiary);
    }
  }

  /**
   * The user agreed to replace the saved diary with the requested one. Busy
   * throughout, so locking cannot interrupt the switch between diaries.
   */
  async confirmReplace(): Promise<void> {
    const request = this.replaceRequest;
    if (!request) return;
    this.replaceRequest = null;
    this.busy = true;
    try {
      if (this.vault && !(await this.flushDraftNow())) return;
      await this.proposeDiary(request.ref, request.text, request.source, true);
    } catch (err) {
      devError('confirmReplace: could not replace the diary', err);
      this.toast('error', t.app.couldNotReplaceDiary);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Once the new diary is written, erase the replaced one's drafts and
   * dictionary: they may be sealed with a key the new diary does not have,
   * and belong to the old diary anyway.
   */
  private async eraseReplacedItems(): Promise<void> {
    try {
      for (const item of PRIVATE_ITEMS) await storage.removeItem(item.store, item.key);
    } catch (err) {
      devError('eraseReplacedItems: could not erase the old drafts', err);
      this.toast('error', t.app.replacedButDraftsRemain);
    }
  }

  cancelReplace(): void {
    this.replaceRequest = null;
  }

  /**
   * An imported or dropped file that is itself encrypted: store it as-is and
   * ask for its password. The current diary is closed first.
   */
  private async adoptEncryptedFile(ref: VaultRef, text: string, replaces = false): Promise<boolean> {
    if (!this.encryptionSupported) {
      this.toast('error', t.privacy.encryptedNeedsSecureConnection);
      return false;
    }
    try {
      await storage.encryption.storeEncrypted(ref, text);
    } catch (err) {
      devError('adoptEncryptedFile: could not store the encrypted diary', err);
      this.toast('error', err instanceof CorruptVaultError ? corruptVaultMessage(err) : t.app.couldNotSaveDiaryInLocation);
      return false;
    }
    if (replaces) await this.eraseReplacedItems();
    await biometric.disable();
    await this.showLockScreen(ref);
    return true;
  }

  /**
   * Reload everything stored beside the diary: drafts, the personal
   * dictionary and preferences. Private items can only be read once an
   * encrypted diary is unlocked.
   */
  private async loadVaultState(): Promise<void> {
    this.drafts = [];
    this.weekStart = 1;
    this.dateFormat = 'auto';
    this.searchOrder = 'newest';
    this.spellcheck = true;
    this.lengthCount = 'both';
    this.countHidesWhileTyping = true;
    this.trackerHaptics = true;
    this.spellWords = [];
    setUserWords([]);
    await Promise.all([
      this.loadDraftsFromDisk(),
      this.loadWeekStart(),
      this.loadDateFormat(),
      this.loadSearchOrder(),
      this.loadSpellcheck(),
      this.loadCountPreferences(),
      this.loadTrackerHaptics(),
      this.loadSpellWords(),
      this.loadLockPreferences(),
      updates.load(),
    ]);
  }

  // --- lock / unlock ------------------------------------------------------
  /** Drop every trace of diary content from memory. */
  private clearDiaryFromMemory(): void {
    this.cancelDraftSave();
    this.resetEditor();
    this.entries = [];
    this.tracker = tracking.EMPTY_TRACKER;
    this.diaryExtra = undefined;
    this.unsavedDiary = false;
    this.drafts = [];
    this.spellWords = [];
    setUserWords([]);
    resetSearch();
    this.selectedKey = null;
    this.paneExpanded = false;
    this.searchHighlight = '';
    this.readingUid = null;
    this.editing = false;
    this.settingsOpen = false;
    this.statsOpen = false;
    this.legacyScoresOpen = false;
    this.exportOpen = false;
    this.encryptionSetupOpen = false;
    this.privacyDialog = null;
    this.pendingKeys = null;
    this.confirmDeleteId = null;
    this.confirmDeleteUid = null;
    this.toasts = [];
  }

  private async showLockScreen(ref: VaultRef, onRequest = false): Promise<void> {
    storage.encryption.lock();
    this.clearDiaryFromMemory();
    this.vault = null;
    this.encrypted = false;
    this.lockedVault = ref;
    this.lockedOnRequest = onRequest;
    // Known before the lock screen shows, so it can lead with biometrics.
    await biometric.refresh();
    this.view = 'locked';
    this.ready = true;
  }

  /**
   * Lock the open encrypted diary: save the draft (encrypted), forget the key
   * and clear the diary from memory. Waits for a diary write already under
   * way (a tap on a habit starts one at once, and a lock asked for when the
   * page is hidden is not asked again); refuses while anything else holds the
   * app busy, if the diary or the draft cannot be saved, so locking never
   * loses work.
   */
  async lock(): Promise<boolean> {
    if (!this.encrypted || !this.vault) return false;
    // The draft first: saving it takes a while, during which a tap can start
    // a diary write, and those must be settled last.
    if (!(await this.flushDraftNow())) return false;
    if (!(await this.settleDiaryWrites())) return false;
    // Nothing is awaited from here to the clear, so no write can start in between.
    if (!this.encrypted || !this.vault || this.busy) return false;
    await this.showLockScreen(this.vault, typeof document === 'undefined' || !document.hidden);
    return true;
  }

  /**
   * Let diary writes under way reach storage, and write once more one that
   * failed: whatever clears the diary from memory (locking, quitting) would
   * lose the changes only held there. False if they still cannot be saved.
   */
  private async settleDiaryWrites(): Promise<boolean> {
    await this.writeDiary.idle();
    if (this.unsavedDiary && !(await this.persist(true))) return false;
    // Taps made while that retry ran.
    await this.writeDiary.idle();
    return !this.unsavedDiary;
  }

  /**
   * Unlock the diary on the lock screen. With a recovery key, `newPassword`
   * replaces the forgotten password straight away.
   */
  async unlock(secret: UnlockSecret, newPassword?: string): Promise<SecretResult> {
    const ref = this.lockedVault;
    if (!ref) return 'failed';
    this.busy = true;
    try {
      await storage.encryption.unlock(ref, secret);
    } catch (err) {
      if (err instanceof WrongSecretError) {
        // A sealed key that no longer opens the diary is of no use.
        if ('masterKey' in secret) await biometric.invalidate();
        return 'wrong-secret';
      }
      devError('unlock: could not open the keyring', err);
      this.toast('error', err instanceof CorruptVaultError ? corruptVaultMessage(err) : t.privacy.couldNotReadDiary);
      return 'failed';
    } finally {
      this.busy = false;
    }
    if (!('masterKey' in secret)) await biometric.passwordUsed();
    if (!(await this.loadVault(ref))) {
      storage.encryption.lock();
      return 'failed';
    }
    if (newPassword !== undefined) {
      const keys = await changePassword(storage.encryption.currentKeys(), newPassword);
      if (await this.rekey(keys)) this.toast('success', t.privacy.passwordChanged);
    }
    return 'ok';
  }

  /** Unlock the diary on the lock screen with biometrics, if they are on and allowed. */
  async unlockWithBiometrics(): Promise<BiometricResult> {
    let masterKey: Uint8Array<ArrayBuffer>;
    try {
      masterKey = await biometric.open({ title: t.privacy.biometricPromptUnlock, cancel: t.privacy.biometricUsePassword });
    } catch (err) {
      return biometricFailure('unlockWithBiometrics', err);
    }
    const result = await this.unlock({ masterKey });
    return result === 'ok' ? 'ok' : 'failed';
  }

  /** Turn biometric unlock on (after a biometric check) or off for the open diary. */
  async setBiometricUnlock(on: boolean): Promise<BiometricResult> {
    if (!on) {
      await biometric.disable();
      return 'ok';
    }
    if (!this.encrypted) return 'failed';
    try {
      const masterKey = await masterBytes(storage.encryption.currentKeys());
      await biometric.enable(masterKey, { title: t.privacy.biometricPromptEnable, cancel: t.common.cancel });
      return 'ok';
    } catch (err) {
      const result = biometricFailure('setBiometricUnlock', err);
      if (result !== 'cancelled') this.toast('error', t.privacy.couldNotEnableBiometric);
      return result;
    }
  }

  // --- encryption management ----------------------------------------------
  /**
   * Derive keys for `password` and return the new recovery key. Nothing is
   * written until `confirmEncryption()`, once the user has saved that key.
   */
  async prepareEncryption(password: string): Promise<string> {
    const { keys, recoveryKey } = await createVaultKeys(password);
    this.pendingKeys = { kind: 'enable', keys };
    return recoveryKey;
  }

  /**
   * Encrypt with the prepared keys: the pending new/imported diary (written
   * encrypted from the start), or else the open diary.
   */
  async confirmEncryption(): Promise<boolean> {
    const pending = this.pendingKeys;
    const diary = this.pendingDiary;
    const ref = diary?.ref ?? this.vault;
    if (pending?.kind !== 'enable' || !ref) return false;
    const parsed = diary ? parseIcs(diary.text) : null;
    if (parsed && !parsed.ok) return false;
    const opened = parsed?.ok ? parsed : this.diary;
    if (this.vault && !(await this.flushDraftNow())) return false;
    this.busy = true;
    try {
      await storage.encryption.enable(ref, serializeIcs(opened), pending.keys);
      if (diary?.replaces) await this.eraseReplacedItems();
      // A new master key: any sealed one is stale, and the password was just chosen.
      await biometric.disable();
      await biometric.passwordUsed();
      this.pendingKeys = null;
      if (diary) {
        this.pendingDiary = null;
        await this.enterVault(ref, opened);
      } else {
        this.encrypted = true;
      }
      this.warnIfCopiesRemain();
      return true;
    } catch (err) {
      devError('confirmEncryption: could not encrypt the diary', err);
      this.toast('error', diary ? t.privacy.couldNotSaveEncryptedDiary : t.privacy.couldNotEncryptDiary);
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** Forget keys prepared for a setup or recovery-key change that was cancelled. */
  discardPendingKeys(): void {
    this.pendingKeys = null;
  }

  private async checkPassword(password: string): Promise<SecretResult> {
    try {
      await storage.encryption.verifyPassword(password);
      return 'ok';
    } catch (err) {
      if (err instanceof WrongSecretError) return 'wrong-secret';
      devError('checkPassword: could not verify the password', err);
      return 'failed';
    }
  }

  /**
   * After a key change, older daily copies must go. If they could not be
   * erased yet, say so: the protection is not complete until they are.
   */
  private warnIfCopiesRemain(): void {
    if (!storage.encryption.copiesRemain()) return;
    this.toast(
      'error',
      this.storageKind === 'device' ? t.privacy.copiesRemainDevice : t.privacy.copiesRemainBrowser,
    );
  }

  /** Rewrite the open diary under rewrapped keys. Toasts on failure. */
  private async rekey(keys: VaultKeys): Promise<boolean> {
    if (!this.vault) return false;
    this.busy = true;
    try {
      await storage.encryption.rekey(this.vault, serializeIcs(this.diary), keys);
      this.warnIfCopiesRemain();
      return true;
    } catch (err) {
      devError('rekey: could not rewrite the diary', err);
      this.toast('error', t.privacy.couldNotRekey);
      return false;
    } finally {
      this.busy = false;
    }
  }

  async changePassword(current: string, next: string): Promise<SecretResult> {
    const checked = await this.checkPassword(current);
    if (checked !== 'ok') return checked;
    const keys = await changePassword(storage.encryption.currentKeys(), next);
    if (!(await this.rekey(keys))) return 'failed';
    await biometric.passwordUsed();
    return 'ok';
  }

  /**
   * Generate a replacement recovery key once `password` checks out. Like
   * setup, it only takes effect with `confirmRecoveryKey()`.
   */
  async prepareRecoveryKey(password: string): Promise<{ result: SecretResult; recoveryKey?: string }> {
    const checked = await this.checkPassword(password);
    if (checked !== 'ok') return { result: checked };
    const { keys, recoveryKey } = await replaceRecoveryKey(storage.encryption.currentKeys());
    this.pendingKeys = { kind: 'recovery', keys };
    return { result: 'ok', recoveryKey };
  }

  async confirmRecoveryKey(): Promise<boolean> {
    const pending = this.pendingKeys;
    if (pending?.kind !== 'recovery') return false;
    if (!(await this.rekey(pending.keys))) return false;
    this.pendingKeys = null;
    return true;
  }

  /** Store the open diary unencrypted again, once `password` checks out. */
  async disableEncryption(password: string): Promise<SecretResult> {
    const ref = this.vault;
    if (!ref || !this.encrypted) return 'failed';
    if (!(await this.flushDraftNow())) return 'failed';
    this.busy = true;
    try {
      await storage.encryption.disable(ref, serializeIcs(this.diary), password);
      this.encrypted = false;
      await biometric.disable();
      return 'ok';
    } catch (err) {
      if (err instanceof WrongSecretError) return 'wrong-secret';
      devError('disableEncryption: could not decrypt the diary', err);
      this.toast('error', t.privacy.couldNotRemoveEncryption);
      return 'failed';
    } finally {
      this.busy = false;
    }
  }

  /** Preferences apply at once; a failed write is logged and reported, not rolled back. */
  private async savePreference(caller: string, save: Promise<void>): Promise<void> {
    try {
      await save;
    } catch (err) {
      devError(`${caller}: could not persist the preference`, err);
      this.toast('error', t.common.couldNotSaveSettings);
    }
  }

  async loadLockPreferences(): Promise<void> {
    try {
      [this.autoLockMinutes, this.lockWhenHidden] = await Promise.all([
        getSavedAutoLock(),
        getSavedLockWhenHidden(),
      ]);
    } catch (err) {
      devError('loadLockPreferences: could not read the lock preferences', err);
    }
  }

  async setAutoLock(minutes: AutoLockMinutes): Promise<void> {
    this.autoLockMinutes = minutes;
    await this.savePreference('setAutoLock', setSavedAutoLock(minutes));
  }

  async setLockWhenHidden(enabled: boolean): Promise<void> {
    this.lockWhenHidden = enabled;
    await this.savePreference('setLockWhenHidden', setSavedLockWhenHidden(enabled));
  }

  /**
   * Import a diary (`.ics` or an encrypted backup): pick a file, parse it, and
   * make it the diary, once the user agrees to replace any saved one. If the
   * open diary is encrypted, the imported entries stay encrypted.
   */
  async importVault(): Promise<void> {
    this.settingsOpen = false;
    if (this.vault && !(await this.flushDraftNow())) return;
    this.busy = true;
    try {
      const text = await storage.pickDiaryText();
      if (text !== null) await this.proposeDiary(APP_VAULT, text, 'import');
    } catch (err) {
      devError('importVault: could not import the diary', err);
      this.toast('error', t.app.couldNotImportDiary);
    } finally {
      this.busy = false;
    }
  }

  /** A diary dropped onto the welcome zone (desktop path drop). */
  async openDroppedPath(path: string): Promise<void> {
    if (!isDiaryFileName(path)) {
      this.toast('error', t.app.dropDiaryFile);
      return;
    }
    this.busy = true;
    try {
      if (this.vault && !(await this.flushDraftNow())) return;
      const text = await storage.readDroppedPath(path);
      if (text !== null) await this.proposeDiary(APP_VAULT, text, 'import');
    } catch (err) {
      devError('openDroppedPath: could not read the file', err);
      this.toast('error', t.app.couldNotOpenFile);
    } finally {
      this.busy = false;
    }
  }

  /** A diary dropped onto the welcome zone in a browser (File object). */
  async openDroppedFile(file: File): Promise<void> {
    if (!isDiaryFileName(file.name)) {
      this.toast('error', t.app.dropDiaryFile);
      return;
    }
    this.busy = true;
    try {
      if (this.vault && !(await this.flushDraftNow())) return;
      await this.proposeDiary(APP_VAULT, await file.text(), 'import');
    } catch {
      this.toast('error', t.app.couldNotOpenFile);
    } finally {
      this.busy = false;
    }
  }


  // --- writing ------------------------------------------------------------
  /**
   * Commit the current editor contents as a new entry: update memory, rebuild
   * search, and persist. On success the backing draft is removed, the editor
   * is cleared and the calendar shows the entry's month.
   */
  async commit(): Promise<void> {
    const title = this.draftTitle.trim();
    if (!title && !this.draftContent.trim()) {
      this.toast('info', t.app.writeSomethingFirst);
      return;
    }

    const fields = {
      // Saved empty, not as a translated "Untitled": the diary file stays the
      // same whatever language the app is in, and each view shows the fallback.
      title,
      content: this.draftContent,
      location: this.draftLocation.trim() || undefined,
      date: keyToDate(this.draftDateKey),
    };

    if (this.editingUid) {
      // Revise the existing entry in place, keeping its UID. Snapshot the prior
      // version first so the edit can be undone.
      const uid = this.editingUid;
      const previous = this.entries.find((e) => e.uid === uid);
      if (!previous) {
        this.toast('error', t.app.entryGone);
        await this.flushDraftNow();
        return;
      }
      const updated: DiaryEntry = { ...previous, ...fields };
      this.entries = this.entries.map((e) => (e.uid === uid ? updated : e));
      if (this.vault && !(await this.persist())) {
        // Keep the autosaved revision open and restore the committed in-memory
        // value. A retry can safely attempt the vault write again later.
        this.entries = this.entries.map((e) => (e.uid === uid ? previous : e));
        await this.flushDraftNow();
        return;
      }
      const snapshot = { ...previous };
      this.toast('success', t.app.entryUpdated, {
        label: t.common.undo,
        run: () => void this.restoreEntry(snapshot),
      });
    } else {
      const entry: DiaryEntry = { uid: generateUid(), ...fields };
      this.entries = [...this.entries, entry];

      if (!(await this.persist())) {
        this.entries = this.entries.filter((candidate) => candidate.uid !== entry.uid);
        await this.flushDraftNow();
        return;
      }
    }

    // A committed entry must no longer linger as a draft.
    this.cancelDraftSave();
    if (this.draftId) await this.removeDraft(this.draftId);
    this.leaveEditorForCalendar();
  }

  /**
   * Turn an entry in the day pane into the editor to revise it. On the next
   * commit the entry is updated in place rather than duplicated.
   */
  async editEntry(entry: DiaryEntry): Promise<void> {
    // Preserve whatever was already in the editor before swapping it.
    await this.flushDraftNow();
    this.editingUid = entry.uid;
    const saved = findEntryDraft(this.drafts, entry.uid);
    this.draftId = saved?.id ?? randomId();
    this.draftSaved = !!saved;
    this.draftTitle = saved?.title ?? entry.title;
    this.draftLocation = saved?.location ?? entry.location ?? '';
    this.draftContent = saved?.content ?? entry.content;
    this.draftDateKey = saved?.dateKey ?? dateKey(entry.date);
    this.openEditor();
  }

  /**
   * Start a fresh entry dated `key` in the day pane. Work already in the
   * editor is stashed to the drafts list first, so nothing in progress is lost.
   */
  async newEntryOn(key: string): Promise<void> {
    if (this.hasEditorContent() && !(await this.flushDraftNow())) return;
    this.cancelDraftSave();
    this.resetEditor();
    this.draftDateKey = key;
    this.openEditor();
  }

  /**
   * Resume writing whatever is loaded in the editor: a fresh entry for today,
   * or the work in progress the user left when they last stopped editing.
   */
  resumeWriting(): void {
    this.openEditor();
  }

  /**
   * Go back to reading. Work in progress is flushed to drafts and stays
   * loaded, so resuming picks up exactly where the user left off. Opening an
   * entry for editing and leaving it untouched leaves nothing behind.
   */
  stopEditing(): void {
    if (!this.editing) return;
    this.editing = false;
    if (this.editingUid && this.revisionUnchanged()) {
      const id = this.draftId;
      this.cancelDraftSave();
      this.resetEditor();
      if (id && this.drafts.some((d) => d.id === id)) void this.removeDraft(id);
      return;
    }
    // The draft strip (`parkedDraft`) shows where the work went.
    if (this.hasEditorContent()) void this.flushDraftNow();
  }

  /**
   * The work waiting while the user reads, shown as a strip that reopens it
   * with one tap: what was left in the editor or, when that is empty (after a
   * restart, or once it is saved), the most recently edited draft.
   */
  get parkedDraft(): ParkedDraft | null {
    if (this.editing) return null;
    if (this.hasEditorContent()) {
      return {
        id: this.draftId,
        revision: !!this.editingUid,
        title: this.draftTitle,
        location: this.draftLocation,
        content: this.draftContent,
        dateKey: this.draftDateKey,
      };
    }
    const latest = this.drafts.reduce<StoredDraft | null>(
      (newest, d) => (!newest || d.updatedAt > newest.updatedAt ? d : newest),
      null,
    );
    return latest && { ...latest, revision: !!latest.editingUid };
  }

  /**
   * Whether `uid` has changes waiting outside the editor (left in it, or in a
   * saved draft), so its reader can say the text shown is not the latest.
   */
  hasPendingEdit(uid: string): boolean {
    if (this.editingUid === uid && !this.editing && this.editorHasChanges) return true;
    return !!findEntryDraft(this.drafts, uid);
  }

  /** Reopen the parked draft (see `parkedDraft`). */
  resumeParked(): void {
    const parked = this.parkedDraft;
    if (!parked) return;
    if (this.hasEditorContent() || !parked.id) this.resumeWriting();
    else void this.openDraft(parked.id);
  }

  /** Start a fresh entry dated today; work in progress is kept in drafts. */
  startNewEntry(): Promise<void> {
    return this.newEntryOn(dateKey(new Date()));
  }

  /**
   * Minimize the editor (its button, Escape, back) and return to what was on
   * screen when it opened: the calendar, or the day being read. Work in
   * progress is kept as in `stopEditing`. A changed revision never returns to
   * its own day, where the old text would read as if the edit had been lost:
   * it goes to the calendar, with the draft strip in sight.
   */
  closeEditor(): void {
    const origin = this.editorOrigin;
    const revised =
      this.editingUid && this.editorHasChanges
        ? this.entries.find((e) => e.uid === this.editingUid)
        : undefined;
    this.stopEditing();
    if (!origin) return;
    this.editorOrigin = null;
    if (origin.selectedKey && !(revised && dateKey(revised.date) === origin.selectedKey)) {
      this.selectedKey = origin.selectedKey;
      this.readingUid = origin.readingUid;
      this.searchHighlight = origin.searchHighlight;
    } else {
      this.hidePane();
    }
    this.currentMonth = origin.currentMonth;
  }

  /** Show the editor in the day pane, on the day the draft is dated. */
  private openEditor(): void {
    // Swapping drafts inside the editor keeps the original place to return to.
    if (!this.editing) {
      this.editorOrigin = {
        selectedKey: this.selectedKey,
        currentMonth: this.currentMonth,
        readingUid: this.readingUid,
        searchHighlight: this.searchHighlight,
      };
    }
    this.clearSearchFocus();
    this.selectedKey = this.draftDateKey;
    this.currentMonth = startOfMonth(keyToDate(this.draftDateKey));
    this.editing = true;
  }

  /** True while revising an entry without having changed anything yet. */
  private revisionUnchanged(): boolean {
    const entry = this.editingUid
      ? this.entries.find((e) => e.uid === this.editingUid)
      : undefined;
    return (
      !!entry &&
      this.draftTitle === entry.title &&
      this.draftLocation === (entry.location ?? '') &&
      this.draftContent === entry.content &&
      this.draftDateKey === dateKey(entry.date)
    );
  }

  // --- drafts -------------------------------------------------------------
  /** Pull persisted drafts into memory. */
  async loadDraftsFromDisk(): Promise<void> {
    try {
      this.drafts = await loadDrafts();
    } catch (err) {
      devError('loadDraftsFromDisk: could not read persisted drafts', err);
      // Encrypted drafts wait for the unlock, which loads them again.
      if (!(err instanceof VaultLockedError)) this.toast('error', t.app.couldNotReadDrafts);
    }
  }

  /** Restore the saved week-start preference on boot (defaults to Monday). */
  async loadWeekStart(): Promise<void> {
    try {
      this.weekStart = await getSavedWeekStart();
    } catch (err) {
      devError('loadWeekStart: could not read the week-start preference', err);
    }
  }

  /** Change the first day of the week and persist it. */
  async setWeekStart(weekStart: WeekStart): Promise<void> {
    this.weekStart = weekStart;
    await this.savePreference('setWeekStart', setSavedWeekStart(weekStart));
  }

  /** Restore the saved date-format preference on boot (defaults to the system locale). */
  async loadDateFormat(): Promise<void> {
    try {
      this.dateFormat = await getSavedDateFormat();
    } catch (err) {
      devError('loadDateFormat: could not read the date-format preference', err);
    }
  }

  /** Change how day labels are written and persist it. */
  async setDateFormat(format: DateFormat): Promise<void> {
    this.dateFormat = format;
    await this.savePreference('setDateFormat', setSavedDateFormat(format));
  }

  /** Restore the saved search order on boot (defaults to newest first). */
  async loadSearchOrder(): Promise<void> {
    try {
      this.searchOrder = await getSavedSearchOrder();
    } catch (err) {
      devError('loadSearchOrder: could not read the search-order preference', err);
    }
  }

  /** Choose which end of the diary search results start from and persist it. */
  async setSearchOrder(order: SearchOrder): Promise<void> {
    this.searchOrder = order;
    await this.savePreference('setSearchOrder', setSavedSearchOrder(order));
  }

  /**
   * Restore the app language on boot. Without a saved choice it follows the
   * system, unless the public site linked here in another language
   * (`/app/?lang=es`): that choice is kept.
   */
  async loadLanguage(): Promise<void> {
    try {
      this.language = await getSavedLanguage();
      const hint = this.language ? null : addressLocale();
      if (hint) await this.setLanguage(hint);
    } catch (err) {
      devError('loadLanguage: could not read the language preference', err);
    }
    try {
      await i18n.use(this.language ?? systemLocale());
    } catch (err) {
      // A catalog that fails to load leaves the app in English, never stuck.
      devError('loadLanguage: could not load the language', err);
    }
  }

  /** Change the app language (`null` follows the system) and persist it. */
  async setLanguage(language: Locale | null): Promise<void> {
    this.language = language;
    i18n.use(language ?? systemLocale()).catch((err) => devError('setLanguage: could not load the language', err));
    await this.savePreference('setLanguage', setSavedLanguage(language));
  }

  /** Restore the saved spell-check preferences on boot (on, in the app language). */
  async loadSpellcheck(): Promise<void> {
    try {
      [this.spellcheck, this.spellLanguages] = await Promise.all([getSavedSpellcheck(), getSavedSpellLanguages()]);
    } catch (err) {
      devError('loadSpellcheck: could not read the spell-check preference', err);
    }
  }

  /**
   * Check spelling in `language` too, or stop checking it. Turning the last
   * one off turns spell check off; choosing just the app language follows it
   * again when the app language changes.
   */
  async setSpellLanguage(language: Locale, on: boolean): Promise<void> {
    const next = on
      ? [...new Set([...this.spellLocales, language])]
      : this.spellLocales.filter((other) => other !== language);
    if (!next.length) return this.setSpellcheck(false);
    const languages = next.length === 1 && next[0] === i18n.locale ? null : next;
    this.spellLanguages = languages;
    if (!this.spellcheck) void this.setSpellcheck(true);
    await this.savePreference('setSpellLanguages', setSavedSpellLanguages(languages));
  }

  /** Turn native spell-check highlighting on/off and persist it. */
  async setSpellcheck(enabled: boolean): Promise<void> {
    this.spellcheck = enabled;
    await this.savePreference('setSpellcheck', setSavedSpellcheck(enabled));
  }

  /** Restore the length-count preferences on boot (both counts, hidden while typing). */
  async loadCountPreferences(): Promise<void> {
    try {
      [this.lengthCount, this.countHidesWhileTyping] = await Promise.all([
        getSavedLengthCount(),
        getSavedCountHidesWhileTyping(),
      ]);
    } catch (err) {
      devError('loadCountPreferences: could not read the length-count preferences', err);
    }
  }

  /** Choose what the editor's length count shows and persist it. */
  async setLengthCount(shown: LengthCount): Promise<void> {
    this.lengthCount = shown;
    await this.savePreference('setLengthCount', setSavedLengthCount(shown));
  }

  /** Choose whether the length count steps aside while typing and persist it. */
  async setCountHidesWhileTyping(enabled: boolean): Promise<void> {
    this.countHidesWhileTyping = enabled;
    await this.savePreference('setCountHidesWhileTyping', setSavedCountHidesWhileTyping(enabled));
  }

  async loadTrackerHaptics(): Promise<void> {
    try {
      this.trackerHaptics = await getSavedTrackerHaptics();
    } catch (err) {
      devError('loadTrackerHaptics: could not read the tracker haptics preference', err);
    }
  }

  async setTrackerHaptics(enabled: boolean): Promise<void> {
    this.trackerHaptics = enabled;
    await this.savePreference('setTrackerHaptics', setSavedTrackerHaptics(enabled));
  }

  /** Restore the personal spell-check dictionary on boot. */
  async loadSpellWords(): Promise<void> {
    try {
      this.spellWords = await getSavedSpellWords();
      setUserWords(this.spellWords);
    } catch (err) {
      devError('loadSpellWords: could not read the personal dictionary', err);
    }
  }

  /**
   * Add a word to the personal dictionary and persist the updated list. With
   * `announce` (adding from the editor, where nothing else shows it) a toast
   * confirms it and offers an Undo.
   */
  addSpellWord(word: string, announce = false): void {
    this.saveSpellWords(addUserWord(word));
    if (announce) {
      this.toast('success', fmt(t.app.wordAdded, { word }), {
        label: t.common.undo,
        run: () => this.removeSpellWord(word, false),
      });
    }
  }

  /**
   * Remove a word from the personal dictionary. With `announce` (the default)
   * a toast offers an Undo to bring it back.
   */
  removeSpellWord(word: string, announce = true): void {
    this.saveSpellWords(removeUserWord(word));
    if (announce) {
      this.toast('info', fmt(t.app.wordRemoved, { word }), {
        label: t.common.undo,
        run: () => this.addSpellWord(word),
      });
    }
  }

  /**
   * Show `words` and persist them. The plain array is what gets stored: the
   * reactive proxy `spellWords` becomes cannot be structured-cloned by IndexedDB.
   */
  private saveSpellWords(words: string[]): void {
    this.spellWords = words;
    void setSavedSpellWords(words).catch((err) => {
      devError('saveSpellWords: could not persist the personal dictionary', err);
      this.toast('error', t.common.couldNotSaveSettings);
    });
  }

  /**
   * Whether leaving the editor keeps something waiting: there is content, and
   * a revision differs from its entry.
   */
  get editorHasChanges(): boolean {
    return this.hasEditorContent() && !(this.editingUid && this.revisionUnchanged());
  }

  /** Whether the editor holds anything worth saving. */
  hasEditorContent(): boolean {
    return !!(
      this.draftTitle.trim() ||
      this.draftContent.trim() ||
      this.draftLocation.trim()
    );
  }

  /** Clear the editor back to a fresh, unsaved draft. */
  resetEditor(): void {
    this.editingUid = null;
    this.draftId = null;
    this.draftSaved = false;
    this.draftTitle = '';
    this.draftLocation = '';
    this.draftContent = '';
    this.draftDateKey = dateKey(new Date());
  }

  private cancelDraftSave(): void {
    if (this.draftSaveTimer) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
    }
  }

  /** Debounced autosave — called as the user types. */
  scheduleDraftSave(): void {
    this.cancelDraftSave();
    this.draftSaveTimer = setTimeout(() => {
      this.draftSaveTimer = null;
      void this.flushDraft();
    }, 600);
  }

  /**
   * Write the current editor contents into the persisted draft list right now.
   * Creates a draft id on first save so subsequent edits update the same one.
   * Empty editors are ignored so we never persist a blank draft.
   */
  async flushDraft(): Promise<boolean> {
    // An untouched revision is not a draft: the entry itself already holds it.
    if (!this.hasEditorContent() || this.revisionUnchanged()) {
      this.draftSaved = false;
      return true;
    }
    if (!this.draftId) this.draftId = randomId();

    const draft: StoredDraft = {
      id: this.draftId,
      editingUid: this.editingUid ?? undefined,
      title: this.draftTitle,
      location: this.draftLocation,
      content: this.draftContent,
      dateKey: this.draftDateKey,
      updatedAt: Date.now(),
    };

    this.drafts = upsertDraft(this.drafts, draft);
    try {
      await this.persistDraftList(this.drafts);
      // Unless the editor moved on to other work meanwhile.
      if (this.draftId === draft.id) this.draftSaved = true;
      return true;
    } catch (err) {
      if (this.draftId === draft.id) this.draftSaved = false;
      devError('flushDraft: could not persist the draft list', err);
      this.toast('error', t.app.draftNotSaved);
      return false;
    }
  }

  /** Flush immediately (used on collapse / app close). */
  async flushDraftNow(): Promise<boolean> {
    this.cancelDraftSave();
    return this.flushDraft();
  }

  /**
   * Before the app closes: save the draft and let diary writes still on
   * their way (a score or habit just changed) reach storage. False when the
   * draft or the diary couldn't be saved; a failed diary write has already
   * been reported.
   */
  async flushBeforeQuit(): Promise<boolean> {
    const draftSaved = await this.flushDraftNow();
    return (await this.settleDiaryWrites()) && draftSaved;
  }

  private async removeDraft(id: string): Promise<boolean> {
    const previous = this.drafts;
    this.drafts = this.drafts.filter((d) => d.id !== id);
    try {
      await this.persistDraftList(this.drafts);
      if (id === this.draftId) this.draftSaved = false;
      return true;
    } catch (err) {
      this.drafts = previous;
      devError('removeDraft: could not persist the draft list', err);
      this.toast('error', t.app.couldNotUpdateDrafts);
      return false;
    }
  }

  /** Load a saved draft into the editor, stashing whatever was being written. */
  async openDraft(id: string): Promise<void> {
    // Don't lose the in-progress work: persist it before swapping.
    await this.flushDraftNow();
    const d = this.drafts.find((x) => x.id === id);
    if (!d) return;
    this.editingUid =
      d.editingUid && this.entries.some((entry) => entry.uid === d.editingUid)
        ? d.editingUid
        : null;
    this.draftId = d.id;
    this.draftSaved = true;
    this.draftTitle = d.title;
    this.draftLocation = d.location;
    this.draftContent = d.content;
    this.draftDateKey = d.dateKey;
    this.openEditor();
  }

  /** Open the shared confirmation dialog for deleting/discarding a draft. */
  requestDeleteDraft(id: string): void {
    this.confirmDeleteId = id;
  }
  cancelDeleteDraft(): void {
    this.confirmDeleteId = null;
  }
  /** The pending deletion targets the draft open in the editor ("Discard"). */
  get discardingOpenDraft(): boolean {
    return this.editing && this.confirmDeleteId !== null && this.confirmDeleteId === this.draftId;
  }
  /** Carry out the pending deletion (both "Delete" and "Discard" land here). */
  async confirmDeleteDraft(): Promise<void> {
    const id = this.confirmDeleteId;
    const discarding = this.discardingOpenDraft;
    this.confirmDeleteId = null;
    if (!id) return;
    if (await this.deleteDraft(id)) {
      this.toast('info', discarding ? t.app.draftDiscarded : t.app.draftDeleted);
    }
  }

  /** Delete a draft; if it was open, the editor is cleared and closed. */
  async deleteDraft(id: string): Promise<boolean> {
    if (this.draftId === id) this.cancelDraftSave();
    if (!(await this.removeDraft(id))) return false;
    if (this.draftId === id) {
      if (this.editing) this.leaveEditorForCalendar();
      else this.resetEditor();
    }
    return true;
  }

  /**
   * Finish a writing session (saved or discarded): clear
   * the editor and return to the calendar, on the month the entry was dated.
   */
  private leaveEditorForCalendar(): void {
    const month = startOfMonth(keyToDate(this.draftDateKey));
    this.resetEditor();
    this.editing = false;
    this.hidePane();
    this.currentMonth = month;
  }

  // --- committed entry deletion -------------------------------------------
  /**
   * Show the confirmation dialog for a committed entry. Mirrors the draft
   * delete flow so the destructive action is always one extra click away.
   */
  requestDeleteEntry(uid: string): void {
    this.confirmDeleteUid = uid;
  }
  cancelDeleteEntry(): void {
    this.confirmDeleteUid = null;
  }
  /** Apply the pending delete. Persists if a vault file is open. */
  async confirmDeleteEntry(): Promise<void> {
    const uid = this.confirmDeleteUid;
    this.confirmDeleteUid = null;
    if (!uid) return;
    await this.deleteEntry(uid);
  }

  /**
   * Remove a committed entry from memory and (if a vault is open) from disk.
   * If the day pane was showing that entry on that day, close it: the user
   * just deleted the thing they were reading.
   */
  async deleteEntry(uid: string): Promise<void> {
    const index = this.entries.findIndex((e) => e.uid === uid);
    if (index === -1) return;
    const removed = this.entries[index];
    const previousEntries = this.entries;
    this.entries = this.entries.filter((e) => e.uid !== uid);
    if (this.vault && !(await this.persist())) {
      this.entries = previousEntries;
      return;
    }
    // If we were editing this entry, drop the editor state.
    if (this.editingUid === uid) {
      this.editing = false;
      this.resetEditor();
    }
    // If the open day no longer has anything or the focused entry is gone,
    // close the pane — nothing to show.
    if (this.readingUid === uid) this.readingUid = null;
    if (this.selectedKey && this.entriesByDay.get(this.selectedKey)?.length === 0) {
      this.closeDay();
    }
    this.toast('info', t.app.entryDeleted, {
      label: t.common.undo,
      run: () => void this.restoreEntry(removed, index),
    });
  }

  /**
   * Put an entry back after an undo. Used for both flavours of undo: restoring
   * a just-deleted entry (with its original position) and reverting an in-place
   * edit (the entry is still present, so it's swapped back by UID).
   */
  private async restoreEntry(entry: DiaryEntry, index?: number): Promise<void> {
    const previousEntries = this.entries;
    const exists = this.entries.some((e) => e.uid === entry.uid);
    if (exists) {
      // Revert an edit: swap the current version back to the snapshot.
      this.entries = this.entries.map((e) => (e.uid === entry.uid ? entry : e));
    } else {
      // Re-insert a deleted entry at (or near) its former position.
      const next = [...this.entries];
      next.splice(Math.min(index ?? next.length, next.length), 0, entry);
      this.entries = next;
    }
    if (this.vault && !(await this.persist())) this.entries = previousEntries;
  }

  /** The last diary write failed: what is in memory is not what is stored. */
  private unsavedDiary = false;

  /**
   * Write the diary as it is when the write starts, one write at a time. A
   * diary closed in the meantime (locked, deleted) is not written.
   */
  private writeDiary = createWriteQueue(async () => {
    const vault = this.vault;
    if (!vault) return false;
    this.busy = true;
    try {
      // Serializing a huge diary blocks the main thread: let the "Saving…"
      // state reach the screen first.
      await nextPaint();
      // Locked or deleted while waiting: this.diary is empty by now.
      if (this.vault !== vault) return false;
      await storage.writeVault(vault, serializeIcs(this.diary));
      this.unsavedDiary = false;
      return true;
    } catch (err) {
      devError('persist: could not write the diary', err);
      this.unsavedDiary = true;
      return false;
    } finally {
      this.busy = false;
    }
  });

  /**
   * Write the open diary to its vault. Toasts on failure and, unless `quiet`
   * (small changes saved as they happen), on success.
   */
  private async persist(quiet = false): Promise<boolean> {
    if (!this.vault) return false;
    const saved = await this.writeDiary.run();
    if (!saved) this.toast('error', t.app.writeFailed);
    else if (!quiet) this.toast('success', this.storageKind === 'device' ? t.app.savedDevice : t.app.savedBrowser);
    return saved;
  }

  // --- day tracking -------------------------------------------------------
  /** Days with something tracked, oldest first, for streak lookups. */
  trackedDayKeys = $derived.by(() => tracking.trackedDays(this.tracker));

  /** A habit's streak on day `key`. */
  streakOn(habitId: string, key: string): number {
    return tracking.streakOn(this.tracker, this.trackedDayKeys, habitId, key, dateKey(new Date()));
  }

  /** Days in a row the score passed, or failed, up to day `key`. */
  passRun(key: string): { passed: boolean; length: number } | null {
    return tracking.passRun(this.tracker, this.trackedDayKeys, key, dateKey(new Date()));
  }

  /** Apply a tracker change and save it straight away, without a toast. */
  private changeTracker(next: Tracker): void {
    if (next === this.tracker) return;
    this.tracker = next;
    void this.persist(true);
  }

  setDayScore(key: string, value: number | null): void {
    this.changeTracker(tracking.setScore(this.tracker, key, value));
  }

  /** Give many days a score at once, each on the scale it was given on. */
  importDayScores(scores: ReadonlyMap<string, DayScore>): void {
    this.changeTracker(tracking.importScores(this.tracker, scores));
  }

  setHabitMark(key: string, habitId: string, mark: HabitMark | undefined): void {
    this.changeTracker(tracking.setMark(this.tracker, key, habitId, mark));
  }

  setHabitStreak(key: string, habitId: string, length: number | null): void {
    this.changeTracker(tracking.setStreak(this.tracker, key, habitId, length));
  }

  addHabit(name: string): void {
    this.changeTracker(tracking.addHabit(this.tracker, name));
  }

  renameHabit(id: string, name: string): void {
    this.changeTracker(tracking.renameHabit(this.tracker, id, name));
  }

  setHabitArchived(id: string, archived: boolean): void {
    this.changeTracker(tracking.setHabitArchived(this.tracker, id, archived));
  }

  setScoreScale(scale: number): void {
    this.changeTracker(tracking.setScoreScale(this.tracker, scale));
  }

  setUnmarkedDays(rule: UnmarkedDays): void {
    this.changeTracker(tracking.setUnmarkedDays(this.tracker, rule));
  }

  setPassMark(mark: number): void {
    this.changeTracker(tracking.setPassMark(this.tracker, mark));
  }

  setPassStreak(on: boolean): void {
    this.changeTracker(tracking.setPassStreak(this.tracker, on));
  }

  // --- import / export ----------------------------------------------------

  /**
   * Delete the diary, its copies and its private items, then return to the
   * Welcome screen. Also available from the lock screen, for a diary whose
   * password and recovery key are both lost.
   */
  async forgetVault(): Promise<void> {
    if (this.vault && !(await this.flushDraftNow())) return;
    const ref = this.vault ?? this.lockedVault;
    try {
      for (const item of PRIVATE_ITEMS) await storage.removeItem(item.store, item.key);
      if (ref) await storage.forgetVault(ref);
    } catch (err) {
      devError('forgetVault: could not delete the diary', err);
      this.toast('error', t.app.couldNotDeleteDiary);
      return;
    }
    storage.encryption.keepSessionFor(null);
    await biometric.disable();
    this.clearDiaryFromMemory();
    this.vault = null;
    this.lockedVault = null;
    this.encrypted = false;
    this.view = 'welcome';
  }

  /**
   * Export a backup copy wherever the user chooses (download on web). An
   * encrypted diary exports encrypted unless the user explicitly asks for a
   * plain `.ics`.
   */
  async exportVault(format: BackupFormat = this.encrypted ? 'encrypted' : 'plain'): Promise<void> {
    this.busy = true;
    try {
      const ics = serializeIcs(this.diary);
      const saved = format === 'encrypted'
        ? await storage.saveBackup(
            await storage.encryption.exportEncrypted(ics),
            'icarus-diary-backup.icarus',
          )
        : await storage.saveBackup(ics, 'icarus-diary-backup.ics');
      if (!saved) return;
      this.toast('success', format === 'encrypted' ? t.app.encryptedBackupExported : t.app.backupExported);
      this.exportOpen = false;
      this.settingsOpen = false;
    } catch (err) {
      this.toast('error', err instanceof BackupExistsError ? t.app.backupExists : t.app.exportFailed);
    } finally {
      this.busy = false;
    }
  }

  /** True while writing or an overlay is up (blocks reading shortcuts). */
  get overlayOpen(): boolean {
    return (
      this.editing ||
      this.settingsOpen ||
      this.statsOpen ||
      this.legacyScoresOpen ||
      this.exportOpen ||
      this.encryptionSetupOpen ||
      this.privacyDialog !== null ||
      this.confirmDeleteId !== null ||
      this.confirmDeleteUid !== null
    );
  }

  /** Drop any active search highlight / focus (manual navigation). */
  private clearSearchFocus(): void {
    this.searchHighlight = '';
    this.readingUid = null;
  }

  // --- navigation ---------------------------------------------------------
  selectDay(key: string): void {
    this.stopEditing();
    this.clearSearchFocus();
    this.calendarOpen = false;
    this.selectedKey = key;
  }
  /** Phones: open the calendar sheet on `month`. */
  openCalendar(month: Date): void {
    this.currentMonth = startOfMonth(month);
    this.calendarOpen = true;
  }
  /** Open a specific day and bring the calendar to its month. */
  openDay(key: string): void {
    this.stopEditing();
    this.clearSearchFocus();
    this.currentMonth = startOfMonth(keyToDate(key));
    this.selectedKey = key;
  }
  closeDay(): void {
    this.stopEditing();
    this.hidePane();
  }
  /** Close the day pane; full screen only lasts while it is open. */
  private hidePane(): void {
    this.clearSearchFocus();
    this.selectedKey = null;
    this.paneExpanded = false;
  }
  /**
   * Open the previous/next day that has entries, skipping empty days, and keep
   * the calendar on that day's month. It opens on the day's first entry, or
   * its last with `at: 'last'`.
   */
  stepDay(dir: -1 | 1, at: 'first' | 'last' = 'first'): void {
    const key = dir === 1 ? this.nextDayKey : this.prevDayKey;
    if (!key) return;
    this.stopEditing();
    this.clearSearchFocus();
    this.selectedKey = key;
    this.currentMonth = startOfMonth(keyToDate(key));
    if (at === 'last') this.readingUid = this.entriesByDay.get(key)?.at(-1)?.uid ?? null;
  }
  /** Read the entry at `index` of the open day (clamped to its entries). */
  readEntry(index: number): void {
    const entries = this.selectedEntries;
    this.readingUid = entries[Math.min(Math.max(index, 0), entries.length - 1)]?.uid ?? null;
  }
  /**
   * Turn the page like a book: through the open day's entries first, then on
   * to the next day with entries (backwards, onto that day's last entry).
   */
  turnPage(dir: -1 | 1): void {
    const next = this.readingIndex + dir;
    if (next >= 0 && next < this.selectedEntries.length) this.readEntry(next);
    else this.stepDay(dir, dir === 1 ? 'first' : 'last');
  }
  /**
   * The page `turnPage(dir)` would open: the day it is on and the entry shown
   * there (null on an empty day), or null past the first/last entry.
   */
  pageBeside(dir: -1 | 1): { key: string; entry: DiaryEntry | null } | null {
    if (!this.selectedKey) return null;
    const next = this.readingIndex + dir;
    if (next >= 0 && next < this.selectedEntries.length) {
      return { key: this.selectedKey, entry: this.selectedEntries[next] };
    }
    const key = dir === 1 ? this.nextDayKey : this.prevDayKey;
    if (!key) return null;
    const entries = this.entriesByDay.get(key) ?? [];
    return { key, entry: (dir === 1 ? entries[0] : entries.at(-1)) ?? null };
  }
  navigateMonth(delta: number): void {
    this.currentMonth = addMonths(this.currentMonth, delta);
  }
  /** Jump straight to a given month/year (used by the header picker). */
  goToMonth(year: number, month: number): void {
    this.currentMonth = new Date(year, month, 1);
  }
  goToToday(): void {
    this.stopEditing();
    this.clearSearchFocus();
    this.calendarOpen = false;
    this.currentMonth = startOfMonth(new Date());
    this.selectedKey = dateKey(new Date());
  }

  /**
   * Jump from a search hit straight to its day, focusing that entry and
   * carrying the query so the reader can highlight what was searched for.
   */
  jumpToEntry(entry: DiaryEntry, query = ''): void {
    this.stopEditing();
    this.currentMonth = startOfMonth(entry.date);
    this.selectedKey = dateKey(entry.date);
    this.readingUid = entry.uid;
    this.searchHighlight = query;
  }

  // --- toasts -------------------------------------------------------------
  toast(level: ToastLevel, message: string, action?: ToastAction): void {
    const id = ++toastSeq;
    this.toasts = [...this.toasts, { id, level, message, action }];
    // Actionable toasts (e.g. "Undo") linger a little longer so there's time
    // to react before they vanish.
    setTimeout(() => this.dismiss(id), action ? 7000 : 3600);
  }
  dismiss(id: number): void {
    this.toasts = this.toasts.filter((toast) => toast.id !== id);
  }
}

export const app = new AppStore();
