/**
 * Bridge to the native biometric key (`src-tauri/src/biometric.rs`, then
 * `BiometricPlugin.kt` on Android). Elsewhere biometrics are unavailable. On
 * the dev server, `?debug=biometric` fakes a device with a fingerprint
 * enrolled, to work on the UI in a browser.
 */
import { invoke } from '@tauri-apps/api/core';
import { debugFlag } from './debug';
import { runningOnAndroid } from './runtime';

export type BiometricState = 'ready' | 'not-enrolled' | 'unavailable';

/** A secret encrypted by the native biometric key. */
export interface SealedSecret {
  iv: string;
  data: string;
}

/** The native prompt's wording. */
export interface PromptText {
  title: string;
  cancel: string;
}

export type BiometricFailure = 'cancelled' | 'lockout' | 'invalidated' | 'failed' | 'unavailable';

export class BiometricError extends Error {
  constructor(
    readonly code: BiometricFailure,
    message: string,
  ) {
    super(message);
    this.name = 'BiometricError';
  }
}

export interface NativeBiometric {
  status(): Promise<BiometricState>;
  /** Encrypt base64 `secret` under a fresh key, after a biometric check. */
  seal(secret: string, prompt: PromptText): Promise<SealedSecret>;
  /** The base64 secret `seal` protected, after a biometric check. */
  open(sealed: SealedSecret, prompt: PromptText): Promise<string>;
  forget(): Promise<void>;
}

const FAILURES: readonly BiometricFailure[] = ['cancelled', 'lockout', 'invalidated', 'failed', 'unavailable'];

async function call<T>(method: string, payload: object = {}): Promise<T> {
  try {
    return await invoke<T>('biometric', { method, payload });
  } catch (err) {
    const failure = err as { code?: string; message?: string } | null;
    const code = FAILURES.find((known) => known === failure?.code) ?? 'failed';
    throw new BiometricError(code, failure?.message ?? String(err));
  }
}

const tauriBiometric: NativeBiometric = {
  status: async () => (await call<{ state: BiometricState }>('status')).state,
  seal: (secret, prompt) => call('seal', { secret, prompt }),
  open: async (sealed, prompt) => (await call<{ secret: string }>('open', { ...sealed, prompt })).secret,
  forget: () => call('forget'),
};

const unavailable: NativeBiometric = {
  status: async () => 'unavailable',
  seal: async () => {
    throw new BiometricError('unavailable', 'No biometrics on this platform');
  },
  open: async () => {
    throw new BiometricError('unavailable', 'No biometrics on this platform');
  },
  forget: async () => {},
};

/** Dev server only: "seals" in the clear, after a confirm() standing in for the prompt. */
function fakeBiometric(): NativeBiometric {
  const check = (prompt: PromptText) => {
    if (!confirm(`${prompt.title}\n\n(OK: a matching fingerprint. Cancel: ${prompt.cancel})`)) {
      throw new BiometricError('cancelled', 'Cancelled');
    }
  };
  return {
    status: async () => 'ready',
    seal: async (secret, prompt) => {
      check(prompt);
      return { iv: '', data: secret };
    },
    open: async (sealed, prompt) => {
      check(prompt);
      return sealed.data;
    },
    forget: async () => {},
  };
}

export function nativeBiometric(): NativeBiometric {
  if (runningOnAndroid()) return tauriBiometric;
  return debugFlag('biometric') ? fakeBiometric() : unavailable;
}
