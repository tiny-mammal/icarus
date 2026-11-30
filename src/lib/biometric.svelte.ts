/**
 * Biometric unlock for an encrypted diary (Android for now).
 *
 * Turning it on seals the diary's master key with a key in the device's
 * secure hardware that only a strong biometric check can use, once per use,
 * and that enrolling a new fingerprint destroys. The sealed key is kept on
 * this device only, beside the diary, never inside the file: a backup or a
 * copy on another device still opens with the password alone, and the
 * password and recovery key keep working as before.
 *
 * The password is still asked after a week without it: forgetting it loses
 * the diary, since there is no reset. (A restart needs no extra step: the
 * phone asks for its own PIN first, and the key only works after that.)
 */
import { getSavedBiometric, setSavedBiometric, type BiometricRecord } from './config';
import { fromBase64, toBase64 } from './crypto/encoding';
import {
  BiometricError,
  nativeBiometric,
  type BiometricState,
  type PromptText,
} from './biometric-native';
import { devError } from './log';

export { BiometricError };

const DAY = 86_400_000;
/** How long biometrics alone may open the diary since the password was last entered. */
export const PASSWORD_INTERVAL = 7 * DAY;

/** Whether the password is due again, although biometric unlock is on. */
export function passwordDue(record: BiometricRecord, now: number): boolean {
  return now - record.passwordAt >= PASSWORD_INTERVAL || now < record.passwordAt;
}

class BiometricUnlock {
  /** What the device offers; `unavailable` hides the feature. */
  state = $state<BiometricState>('unavailable');
  /** Biometric unlock is on for the diary on this device. */
  enabled = $state(false);
  /** The lock screen needs the password this time (a week without it). */
  passwordDue = $state(false);
  /** Turned off because the device's biometrics changed; said once on the lock screen. */
  invalidated = $state(false);

  private record: BiometricRecord | null = null;
  /** When the password last opened the diary, also while biometric unlock is off. */
  private passwordAt: number | null = null;
  private readonly native = nativeBiometric();

  /** Biometric unlock can be offered right now. */
  get ready(): boolean {
    return this.enabled && this.state === 'ready' && !this.passwordDue;
  }

  /** Read the device's biometrics and the saved record. */
  async refresh(now = Date.now()): Promise<void> {
    try {
      this.state = await this.native.status();
    } catch (err) {
      devError('biometric.refresh: could not read the biometric status', err);
      this.state = 'unavailable';
    }
    if (this.state === 'unavailable') return;
    try {
      this.record = await getSavedBiometric();
    } catch (err) {
      devError('biometric.refresh: could not read the biometric record', err);
      this.record = null;
    }
    this.enabled = this.record !== null;
    this.passwordDue = this.record ? passwordDue(this.record, now) : false;
    if (this.record) this.passwordAt = this.record.passwordAt;
  }

  /**
   * The master key, once a biometric check releases it. Throws a
   * `BiometricError`; when the key is gone, biometric unlock turns off.
   */
  async open(prompt: PromptText, now = Date.now()): Promise<Uint8Array<ArrayBuffer>> {
    // The lock screen may have been open since before the week ran out.
    if (this.record && passwordDue(this.record, now)) this.passwordDue = true;
    if (!this.record || !this.ready) throw new BiometricError('unavailable', 'Biometric unlock is not ready');
    try {
      return fromBase64(await this.native.open(this.record.sealed, prompt));
    } catch (err) {
      if (err instanceof BiometricError && err.code === 'invalidated') await this.invalidate();
      throw err;
    }
  }

  /** The sealed key no longer opens this diary: start over with the password. */
  async invalidate(): Promise<void> {
    await this.disable();
    this.invalidated = true;
  }

  /**
   * The password or recovery key just opened the diary (or set it up), so
   * biometrics may open it again for a week.
   */
  async passwordUsed(now = Date.now()): Promise<void> {
    this.passwordAt = now;
    this.passwordDue = false;
    this.invalidated = false;
    if (!this.record) return;
    this.record = { ...this.record, passwordAt: now };
    await setSavedBiometric(this.record).catch((err: unknown) => {
      devError('biometric.passwordUsed: could not save the biometric record', err);
    });
  }

  /** Seal `masterKey` after a biometric check. Throws a `BiometricError` or a storage error. */
  async enable(masterKey: Uint8Array, prompt: PromptText, now = Date.now()): Promise<void> {
    const sealed = await this.native.seal(toBase64(masterKey), prompt);
    const record = { sealed, passwordAt: this.passwordAt ?? now };
    await setSavedBiometric(record);
    this.record = record;
    this.enabled = true;
    this.passwordDue = false;
    this.invalidated = false;
  }

  /** Forget the sealed key, e.g. when the diary it opens is removed or replaced. */
  async disable(): Promise<void> {
    this.record = null;
    this.enabled = false;
    this.passwordDue = false;
    await Promise.all([
      setSavedBiometric(null).catch((err: unknown) => {
        devError('biometric.disable: could not erase the biometric record', err);
      }),
      this.native.forget().catch((err: unknown) => {
        devError('biometric.disable: could not delete the biometric key', err);
      }),
    ]);
  }
}

export const biometric = new BiometricUnlock();
