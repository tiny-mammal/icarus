// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeIcs } from '../src/lib/ical';

const backup = vi.hoisted(() => ({
  saved: [] as { contents: string; name: string }[],
  storage: null as unknown as object,
  memory: null as unknown as import('../src/lib/storage/types').StorageBackend,
}));

// The real encryption layer over an in-memory browser vault, rebuilt for each
// test (the mock factory itself is only evaluated once).
vi.mock('../src/lib/storage', async () => {
  const types = await import('../src/lib/storage/types');
  const storage = new Proxy({}, {
    get: (_target, prop) => Reflect.get(backup.storage, prop),
  });
  return { ...types, storage };
});

async function freshStorage() {
  const { withEncryption } = await import('../src/lib/storage/encrypted');
  const { createMemoryBackend } = await import('../src/lib/storage/memory');
  const base = {
    kind: 'browser',
    saveBackup: async (contents: string, name: string) => {
      backup.saved.push({ contents, name });
      return true;
    },
    pickDiaryText: async () =>
      serializeIcs({ entries: [{ uid: 'i1', title: 'Imported secret', content: 'Hush', date: new Date(2026, 5, 8) }] }),
  } as unknown as import('../src/lib/storage/types').StorageBackend;
  backup.memory = createMemoryBackend(
    serializeIcs({ entries: [{ uid: 'e1', title: 'First entry', content: 'Something private', date: new Date(2026, 9, 1) }] }),
    base,
  );
  backup.storage = withEncryption(backup.memory);
}

/** A page reload: fresh modules and no key in memory, same stored data. */
async function reload() {
  vi.resetModules();
  const { withEncryption } = await import('../src/lib/storage/encrypted');
  backup.storage = withEncryption(backup.memory);
}
vi.mock('../src/lib/log', () => ({ devError: vi.fn() }));

// A device's biometric key: "sealing" keeps the secret in the clear, and the
// next check succeeds or fails as `outcome` says.
const device = vi.hoisted(() => ({
  state: 'unavailable' as 'ready' | 'unavailable',
  keyAlive: false,
  outcome: 'ok' as 'ok' | 'cancelled' | 'lockout',
}));
vi.mock('../src/lib/biometric-native', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/biometric-native')>();
  const check = () => {
    if (device.outcome !== 'ok') throw new actual.BiometricError(device.outcome, device.outcome);
  };
  return {
    ...actual,
    nativeBiometric: () => ({
      status: async () => device.state,
      seal: async (secret: string) => {
        check();
        device.keyAlive = true;
        return { iv: 'iv', data: secret };
      },
      open: async (sealed: { data: string }) => {
        if (!device.keyAlive) throw new actual.BiometricError('invalidated', 'gone');
        check();
        return sealed.data;
      },
      forget: async () => {
        device.keyAlive = false;
      },
    }),
  };
});

const PASSWORD = 'correct horse battery';

beforeEach(async () => {
  vi.resetModules();
  await freshStorage();
  vi.stubGlobal('$state', (value: unknown) => value);
  vi.stubGlobal('$derived', Object.assign((value: unknown) => value, {
    by: (compute: () => unknown) => compute(),
  }));
  backup.saved.length = 0;
  Object.assign(device, { state: 'unavailable', keyAlive: false, outcome: 'ok' });
});

async function encryptedApp() {
  const { app } = await import('../src/lib/store.svelte');
  await app.init();
  expect(app.view).toBe('main');
  const recoveryKey = await app.prepareEncryption(PASSWORD);
  expect(await app.confirmEncryption()).toBe(true);
  expect(app.encrypted).toBe(true);
  return { app, recoveryKey };
}

describe('encrypted diary flow', () => {
  it('locks, clears memory, and unlocks with the password', async () => {
    const { app } = await encryptedApp();
    app.draftTitle = 'Unsaved thought';
    app.editing = true;

    expect(await app.lock()).toBe(true);
    expect(app.view).toBe('locked');
    expect(app.entries).toEqual([]);
    expect(app.drafts).toEqual([]);
    expect(app.draftTitle).toBe('');
    expect(app.vault).toBeNull();

    expect(await app.unlock({ password: 'not the password' })).toBe('wrong-secret');
    expect(app.view).toBe('locked');

    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
    expect(app.view).toBe('main');
    expect(app.entries.map((entry) => entry.title)).toEqual(['First entry']);
    // The in-progress draft was saved (encrypted) before locking.
    expect(app.drafts.map((draft) => draft.title)).toEqual(['Unsaved thought']);
  });

  it('boots straight to the lock screen', async () => {
    await encryptedApp();
    await reload();
    const { app } = await import('../src/lib/store.svelte');
    await app.init();
    expect(app.view).toBe('locked');
    expect(app.lockedVault).toEqual({ kind: 'app' });
    expect(app.entries).toEqual([]);
    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
    expect(app.entries).toHaveLength(1);
  });

  it('resets a forgotten password with the recovery key', async () => {
    const { app, recoveryKey } = await encryptedApp();
    await app.lock();

    expect(await app.unlock({ recoveryKey }, 'a brand new password')).toBe('ok');
    await app.lock();
    expect(await app.unlock({ password: PASSWORD })).toBe('wrong-secret');
    expect(await app.unlock({ password: 'a brand new password' })).toBe('ok');
  });

  it('gates password changes, recovery keys and removal on the current password', async () => {
    const { app, recoveryKey } = await encryptedApp();

    expect(await app.changePassword('wrong password', 'another password')).toBe('wrong-secret');
    expect(await app.changePassword(PASSWORD, 'another password')).toBe('ok');

    const prepared = await app.prepareRecoveryKey('another password');
    expect(prepared.result).toBe('ok');
    expect(await app.confirmRecoveryKey()).toBe(true);
    await app.lock();
    expect(await app.unlock({ recoveryKey }, 'whatever password')).toBe('wrong-secret');
    expect(await app.unlock({ recoveryKey: prepared.recoveryKey! }, 'final password!')).toBe('ok');

    expect(await app.disableEncryption('another password')).toBe('wrong-secret');
    expect(await app.disableEncryption('final password!')).toBe('ok');
    expect(app.encrypted).toBe(false);
    expect(await app.lock()).toBe(false);
  });

  it('waits for a diary write under way instead of refusing to lock', async () => {
    const { app } = await encryptedApp();
    // A tap on a day's score starts a write at once, and that write holds busy.
    app.setDayScore('2026-10-01', 7);
    expect(app.busy).toBe(true);

    expect(await app.lock()).toBe(true);
    expect(app.view).toBe('locked');
    expect(app.busy).toBe(false);
    // The write finished first: the score is in the stored diary, not lost to the lock.
    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
    expect(app.tracker.days.get('2026-10-01')?.score).toEqual({ value: 7, scale: 10 });
  });

  it('keeps the diary open while a failed write cannot be saved, and locks once it can', async () => {
    const { app } = await encryptedApp();
    const write = vi.spyOn(backup.memory, 'writeVault').mockRejectedValue(new Error('storage is full'));

    app.setDayScore('2026-10-01', 7);
    // The write fails, so the score lives only in memory: locking would lose it.
    expect(await app.lock()).toBe(false);
    expect(app.view).toBe('main');
    expect(app.tracker.days.get('2026-10-01')?.score).toEqual({ value: 7, scale: 10 });

    // Storage comes back: the retry saves it, then the diary locks.
    write.mockRestore();
    expect(await app.lock()).toBe(true);
    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
    expect(app.tracker.days.get('2026-10-01')?.score).toEqual({ value: 7, scale: 10 });
  });

  it('settles a write started while the draft is being saved, before clearing the diary', async () => {
    const { app } = await encryptedApp();
    // Saving the draft takes long enough for a tap on a day's score: its write
    // must reach the vault, not find the diary already cleared.
    const flush = app.flushDraftNow.bind(app);
    vi.spyOn(app, 'flushDraftNow').mockImplementation(async () => {
      const saved = await flush();
      app.setDayScore('2026-10-02', 4);
      return saved;
    });

    expect(await app.lock()).toBe(true);
    expect(app.view).toBe('locked');
    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
    // The diary was not overwritten by an empty one, and the tap was kept.
    expect(app.entries.map((entry) => entry.title)).toEqual(['First entry']);
    expect(app.tracker.days.get('2026-10-02')?.score).toEqual({ value: 4, scale: 10 });
  });

  it('does not write a diary that was locked while the write waited for the screen', async () => {
    const { app } = await encryptedApp();
    const write = vi.spyOn(backup.memory, 'writeVault');
    app.setDayScore('2026-10-03', 6); // starts a write, which waits for the next paint
    write.mockClear();
    // Lock without letting that write settle first, as a careless caller could.
    await (app as unknown as { showLockScreen(ref: unknown): Promise<void> }).showLockScreen(app.vault);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });

  it('refuses an automatic quit while a failed write cannot be saved, and allows it once saved', async () => {
    const { app } = await encryptedApp();
    const write = vi.spyOn(backup.memory, 'writeVault').mockRejectedValue(new Error('storage is full'));

    app.setDayScore('2026-10-01', 7);
    expect(await app.flushBeforeQuit()).toBe(false);

    write.mockRestore();
    expect(await app.flushBeforeQuit()).toBe(true);
  });

  it('exports encrypted by default and plain only on request', async () => {
    const { app } = await encryptedApp();
    await app.exportVault();
    await app.exportVault('plain');

    expect(backup.saved.map((b) => b.name)).toEqual([
      'icarus-diary-backup.icarus',
      'icarus-diary-backup.ics',
    ]);
    expect(backup.saved[0].contents).not.toContain('First entry');
    expect(backup.saved[1].contents).toBe(serializeIcs({ entries: app.entries }));
  });

  it('asks before writing an import, then stores it encrypted from the start', async () => {
    const { app } = await import('../src/lib/store.svelte');
    await app.init();
    const before = await backup.memory.readVault({ kind: 'app' });

    await app.importVault();
    expect(app.replaceRequest?.source).toBe('import');
    expect(await backup.memory.readVault({ kind: 'app' })).toBe(before);
    await app.confirmReplace();
    expect(app.pendingDiary?.source).toBe('import');
    expect(app.encryptionSetupOpen).toBe(true);
    expect(await backup.memory.readVault({ kind: 'app' })).toBe(before);

    await app.prepareEncryption(PASSWORD);
    expect(await app.confirmEncryption()).toBe(true);
    expect(app.pendingDiary).toBeNull();
    expect(app.encrypted).toBe(true);
    expect(app.entries.map((entry) => entry.title)).toEqual(['Imported secret']);
    expect(await backup.memory.readVault({ kind: 'app' })).not.toContain('Imported secret');
  });

  it('imports in plain text only when the user declines protection', async () => {
    const { app } = await import('../src/lib/store.svelte');
    await app.init();

    await app.importVault();
    await app.confirmReplace();
    app.cancelPendingDiary();
    expect(app.entries.map((entry) => entry.title)).toEqual(['First entry']);

    await app.importVault();
    await app.confirmReplace();
    expect(await app.keepPendingDiaryPlain()).toBe(true);
    expect(app.encrypted).toBe(false);
    expect(app.encryptionSetupOpen).toBe(false);
    expect(await backup.memory.readVault({ kind: 'app' })).toContain('Imported secret');
  });

  it('keeps an encrypted browser diary encrypted when importing into it', async () => {
    const { app } = await encryptedApp();
    await app.importVault();
    await app.confirmReplace();
    expect(app.pendingDiary).toBeNull();
    expect(app.encrypted).toBe(true);
    expect(app.entries.map((entry) => entry.title)).toEqual(['Imported secret']);
    expect(await backup.memory.readVault({ kind: 'app' })).not.toContain('Imported secret');
  });

  it('never replaces a saved diary without consent', async () => {
    const { app } = await import('../src/lib/store.svelte');
    await app.init();
    const before = await backup.memory.readVault({ kind: 'app' });

    await app.importVault();
    expect(app.replaceRequest).not.toBeNull();
    app.cancelReplace();
    expect(app.pendingDiary).toBeNull();
    expect(app.entries.map((entry) => entry.title)).toEqual(['First entry']);

    // Welcome after a diary failed to open: starting over must ask too.
    app.view = 'welcome';
    await app.startNewDiary();
    expect(app.replaceRequest?.source).toBe('new');
    app.cancelReplace();
    expect(await backup.memory.readVault({ kind: 'app' })).toBe(before);
  });

  it('replaces the diary together with its drafts, holding busy so nothing can lock midway', async () => {
    const { app } = await encryptedApp();
    const storage = backup.storage as import('../src/lib/storage').SecureStorage;
    await storage.setItem('drafts', 'drafts', [{ id: 'old', title: 'Old draft' }]);

    await app.importVault();
    const replacing = app.confirmReplace();
    expect(app.busy).toBe(true);
    expect(await app.lock()).toBe(false);
    await replacing;

    expect(app.busy).toBe(false);
    expect(app.encrypted).toBe(true);
    expect(app.entries.map((entry) => entry.title)).toEqual(['Imported secret']);
    expect(await storage.getItem('drafts', 'drafts')).toBeNull();
  });
});

describe('biometric unlock', () => {
  const WEEK = 7 * 86_400_000;

  /** An encrypted diary with biometric unlock on, locked. */
  async function biometricApp() {
    device.state = 'ready';
    const { app } = await encryptedApp();
    const { biometric } = await import('../src/lib/biometric.svelte');
    await biometric.refresh();
    expect(await app.setBiometricUnlock(true)).toBe('ok');
    expect(await app.lock()).toBe(true);
    expect(biometric.ready).toBe(true);
    return { app, biometric };
  }

  it('opens the diary with a biometric check, and the password still works', async () => {
    const { app } = await biometricApp();
    expect(await app.unlockWithBiometrics()).toBe('ok');
    expect(app.view).toBe('main');
    expect(app.entries.map((entry) => entry.title)).toEqual(['First entry']);

    await app.lock();
    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
  });

  it('keeps the sealed key beside the diary, never in the file', async () => {
    await biometricApp();
    const record = await backup.memory.getItem<{ sealed: { data: string } }>('settings', 'biometricUnlock');
    expect(record).not.toBeNull();
    expect(await backup.memory.readVault({ kind: 'app' })).not.toContain(record!.sealed.data);
  });

  it('stays locked when the check is cancelled or locked out', async () => {
    const { app } = await biometricApp();
    device.outcome = 'cancelled';
    expect(await app.unlockWithBiometrics()).toBe('cancelled');
    device.outcome = 'lockout';
    expect(await app.unlockWithBiometrics()).toBe('lockout');
    expect(app.view).toBe('locked');
  });

  it('still opens with biometrics after the app restarts', async () => {
    await biometricApp();
    await reload();
    const { app } = await import('../src/lib/store.svelte');
    await app.init();
    expect(app.view).toBe('locked');
    expect(await app.unlockWithBiometrics()).toBe('ok');
  });

  it('asks for the password once a week', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { app, biometric } = await biometricApp();
      vi.setSystemTime(Date.now() + WEEK - 60_000);
      await biometric.refresh();
      expect(biometric.passwordDue).toBe(false);

      // The lock screen stayed open past the deadline.
      vi.setSystemTime(Date.now() + 120_000);
      expect(await app.unlockWithBiometrics()).toBe('failed');
      expect(biometric.passwordDue).toBe(true);
      expect(await app.unlock({ password: PASSWORD })).toBe('ok');
      expect(biometric.passwordDue).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns itself off when the biometric key is gone', async () => {
    const { app, biometric } = await biometricApp();
    device.keyAlive = false; // e.g. a new fingerprint was enrolled
    expect(await app.unlockWithBiometrics()).toBe('failed');
    expect(biometric.invalidated).toBe(true);
    expect(biometric.enabled).toBe(false);
    expect(await backup.memory.getItem('settings', 'biometricUnlock')).toBeNull();

    expect(await app.unlock({ password: PASSWORD })).toBe('ok');
    expect(biometric.invalidated).toBe(false);
  });

  it('refuses a sealed key that does not open this diary', async () => {
    const { app, biometric } = await biometricApp();
    const record = (await backup.memory.getItem<{ sealed: { data: string } }>('settings', 'biometricUnlock'))!;
    const { randomBytes, toBase64 } = await import('../src/lib/crypto/encoding');
    await backup.memory.setItem('settings', 'biometricUnlock', {
      ...record,
      sealed: { ...record.sealed, data: toBase64(randomBytes(32)) },
    });
    await biometric.refresh();

    expect(await app.unlockWithBiometrics()).toBe('failed');
    expect(app.view).toBe('locked');
    expect(biometric.invalidated).toBe(true);
  });

  it('is forgotten with the encryption it belongs to', async () => {
    const { app, biometric } = await biometricApp();
    await app.unlock({ password: PASSWORD });
    expect(await app.disableEncryption(PASSWORD)).toBe('ok');
    expect(biometric.enabled).toBe(false);
    expect(device.keyAlive).toBe(false);
    expect(await backup.memory.getItem('settings', 'biometricUnlock')).toBeNull();
  });
});
