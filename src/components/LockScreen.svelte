<script lang="ts">
  import { onMount } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import BusyLabel from './BusyLabel.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import NewPasswordFields from './NewPasswordFields.svelte';
  import PasswordField from './PasswordField.svelte';
  import Switch from './Switch.svelte';
  import { app } from '../lib/store.svelte';
  import { biometric } from '../lib/biometric.svelte';
  import { t } from '../lib/i18n/index.svelte';

  /**
   * Shown instead of the diary while it is encrypted and locked: unlock with
   * biometrics where they are on, the password, or the recovery key plus a
   * new password. Biometrics are asked for on their own when the app opens or
   * comes back to the front, not right after the user locked it.
   */
  let mode = $state<'password' | 'recovery'>('password');
  let password = $state('');
  let recoveryKey = $state('');
  let newPassword = $state('');
  let newPasswordValid = $state(false);
  let error = $state('');
  let working = $state(false);
  let confirmForget = $state(false);
  // Turn biometric unlock on with this password unlock (asks for the fingerprint after).
  let enableBiometric = $state(false);
  const offerBiometric = $derived(mode === 'password' && biometric.state === 'ready' && !biometric.enabled);

  const canSubmit = $derived(
    mode === 'password' ? password.length > 0 : recoveryKey.trim().length > 0 && newPasswordValid,
  );

  // Why biometrics are not offered this time, although they are on.
  const biometricNotice = $derived(
    biometric.invalidated
      ? t.privacy.biometricInvalidated
      : biometric.enabled && biometric.passwordDue
        ? t.privacy.biometricAfterWeek
        : '',
  );

  // The system prompt can briefly hide the page on some devices; returning
  // from it must not open it again.
  const PROMPT_SETTLE_MS = 1000;
  let promptEndedAt = 0;

  async function unlockWithBiometrics() {
    if (!biometric.ready || working) return;
    working = true;
    error = '';
    try {
      const result = await app.unlockWithBiometrics();
      if (result === 'lockout') error = t.privacy.biometricLockout;
      // A key that is gone, or a password now due, is explained by the notice instead.
      else if (result === 'failed' && !biometric.invalidated && !biometric.passwordDue) {
        error = t.privacy.biometricFailed;
      }
    } finally {
      working = false;
      promptEndedAt = Date.now();
    }
  }

  onMount(() => {
    if (!document.hidden && !app.lockedOnRequest) void unlockWithBiometrics();
    const onVisible = async () => {
      if (document.hidden || Date.now() - promptEndedAt < PROMPT_SETTLE_MS) return;
      await biometric.refresh();
      void unlockWithBiometrics();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  function switchMode(next: 'password' | 'recovery') {
    mode = next;
    error = '';
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!canSubmit || working) return;
    working = true;
    error = '';
    const turnOnBiometric = offerBiometric && enableBiometric;
    try {
      const result = mode === 'password'
        ? await app.unlock({ password })
        : await app.unlock({ recoveryKey }, newPassword);
      if (result === 'wrong-secret') {
        error = mode === 'password' ? t.privacy.passwordIncorrect : t.privacy.recoveryKeyIncorrect;
      } else if (result === 'ok' && turnOnBiometric) {
        await app.setBiometricUnlock(true);
      }
    } finally {
      working = false;
    }
  }

  async function forget() {
    confirmForget = false;
    await app.forgetVault();
  }
</script>

<div class="vignette relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-6">
  <div
    class="pointer-events-none absolute -top-40 h-[34rem] w-[34rem] rounded-full bg-slate/20 blur-3xl"
    in:fade={{ duration: 1200 }}
  ></div>

  <main class="relative flex w-full max-w-sm flex-col items-center" in:fly={{ y: 14, duration: 600, easing: cubicOut }}>
    <div class="mb-6 grid h-14 w-14 place-items-center rounded-full border border-faint text-muted">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
    </div>
    <h1 class="text-2xl font-semibold tracking-tight text-text">{t.privacy.diaryLocked}</h1>
    <p class="mt-2 text-center text-sm text-muted">
      {t.privacy.diaryIsEncrypted}
    </p>
    {#if biometricNotice}
      <p class="mt-5 w-full rounded-lg border border-slate bg-slate-soft/60 px-4 py-3 text-center text-xs leading-relaxed text-muted">
        {biometricNotice}
      </p>
    {/if}

    {#if !app.encryptionSupported}
      <p class="mt-8 rounded-lg border border-amber-300/30 bg-amber-300/5 px-4 py-3 text-sm text-amber-200/90">
        {t.privacy.unlockNeedsSecureConnection}
      </p>
    {:else}
      <form class="mt-8 w-full space-y-4" onsubmit={submit}>
        {#if mode === 'password'}
          <!-- With biometrics on, the keyboard would only cover their prompt. -->
          <PasswordField label={t.privacy.password} bind:value={password} autofocus={!biometric.ready} invalid={!!error} />
          {#if offerBiometric}
            <div class="flex items-center justify-between gap-3 px-0.5">
              <span class="text-sm text-muted">{t.privacy.biometricEnableOnUnlock}</span>
              <Switch
                checked={enableBiometric}
                label={t.privacy.biometricEnableOnUnlock}
                onchange={(on) => (enableBiometric = on)}
              />
            </div>
          {/if}
        {:else}
          <div>
            <label for="recovery-key" class="mb-1.5 block text-xs font-medium text-muted">{t.privacy.recoveryKey}</label>
            <input
              id="recovery-key"
              bind:value={recoveryKey}
              autocomplete="off"
              spellcheck="false"
              autocapitalize="characters"
              placeholder={t.privacy.recoveryKeyPlaceholder}
              aria-invalid={!!error}
              class="w-full rounded-lg border bg-slate-soft px-3 py-2 font-mono text-sm uppercase tracking-wide text-text placeholder:text-muted focus:border-faint focus:outline-none
                {error ? 'border-red-400/60' : 'border-slate'}"
            />
          </div>
          <NewPasswordFields bind:password={newPassword} bind:valid={newPasswordValid} />
        {/if}

        {#if error}
          <p class="text-sm text-red-400" role="alert">{error}</p>
        {/if}

        <button
          type="submit"
          class="w-full rounded-xl border border-faint bg-slate-soft px-6 py-3 text-sm font-medium text-text transition-colors hover:bg-slate disabled:opacity-40"
          disabled={!canSubmit || working}
        >
          {#if working}
            <BusyLabel>{t.privacy.unlocking}</BusyLabel>
          {:else}
            {mode === 'password' ? t.privacy.unlock : t.privacy.unlockAndSetPassword}
          {/if}
        </button>
        {#if mode === 'password' && biometric.ready}
          <button
            type="button"
            class="flex w-full items-center justify-center gap-2 rounded-xl border border-slate px-6 py-3 text-sm font-medium text-muted transition-colors hover:bg-slate-soft hover:text-text disabled:opacity-40"
            onclick={unlockWithBiometrics}
            disabled={working}
          >
            <!-- Lucide "fingerprint" (ISC). -->
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/></svg>
            {t.privacy.unlockWithBiometrics}
          </button>
        {/if}
      </form>

      <button
        class="mt-5 text-xs text-muted underline-offset-4 transition-colors hover:text-text hover:underline"
        onclick={() => switchMode(mode === 'password' ? 'recovery' : 'password')}
      >
        {mode === 'password' ? t.privacy.forgotPassword : t.privacy.usePasswordInstead}
      </button>
    {/if}

    <div class="mt-8 flex gap-4 text-xs text-muted">
      <button class="underline-offset-4 transition-colors hover:text-red-400 hover:underline" onclick={() => (confirmForget = true)}>
        {t.privacy.deleteThisDiary}
      </button>
    </div>
  </main>
</div>

{#if confirmForget}
  <ConfirmDialog
    title={t.privacy.deleteDiaryTitle}
    confirmLabel={t.privacy.deleteDiaryConfirm}
    onconfirm={forget}
    oncancel={() => (confirmForget = false)}
  >
    {app.storageKind === 'device' ? t.privacy.deleteDiaryWarningDevice : t.privacy.deleteDiaryWarningBrowser}
  </ConfirmDialog>
{/if}
