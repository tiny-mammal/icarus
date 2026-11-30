package com.icarus.diary

import android.app.Activity
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class PromptText {
  lateinit var title: String
  lateinit var cancel: String
}

@InvokeArg
class SealArgs {
  /** Base64 bytes to protect (the diary's master key). */
  lateinit var secret: String
  lateinit var prompt: PromptText
}

@InvokeArg
class OpenArgs {
  lateinit var iv: String
  lateinit var data: String
  lateinit var prompt: PromptText
}

/**
 * Biometric unlock (see src/lib/biometric.ts): an AES key in the Android
 * Keystore that can only encrypt or decrypt after a strong (class 3) biometric
 * check, once per use. It never leaves the secure hardware, and enrolling a new
 * fingerprint destroys it, so whoever adds one cannot open the diary.
 *
 * Errors carry a code the app acts on: `cancelled`, `lockout` (too many
 * attempts), `invalidated` (the key is gone) or `failed`.
 */
@TauriPlugin
class BiometricPlugin(private val activity: Activity) : Plugin(activity) {
  private companion object {
    const val KEYSTORE = "AndroidKeyStore"
    const val ALIAS = "icarus-biometric-unlock"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val TAG_BITS = 128
  }

  /** Whether biometrics can be used: `ready`, `not-enrolled` or `unavailable`. */
  @Command
  fun status(invoke: Invoke) {
    val state = when (BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG)) {
      BiometricManager.BIOMETRIC_SUCCESS -> "ready"
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "not-enrolled"
      else -> "unavailable"
    }
    val result = JSObject()
    result.put("state", state)
    invoke.resolve(result)
  }

  /** Encrypt `secret` under a fresh key, after a biometric check. */
  @Command
  fun seal(invoke: Invoke) {
    val args = invoke.parseArgs(SealArgs::class.java)
    val cipher = try {
      deleteKey()
      Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, createKey()) }
    } catch (e: Exception) {
      invoke.reject("Could not create the biometric key: ${e.message}", "failed")
      return
    }
    authenticate(invoke, args.prompt, cipher) { unlocked ->
      val data = unlocked.doFinal(decode(args.secret))
      JSObject().apply {
        put("iv", encode(unlocked.iv))
        put("data", encode(data))
      }
    }
  }

  /** Decrypt what `seal` returned, after a biometric check. */
  @Command
  fun open(invoke: Invoke) {
    val args = invoke.parseArgs(OpenArgs::class.java)
    val key = keyStore().getKey(ALIAS, null) as SecretKey?
    if (key == null) {
      invoke.reject("The biometric key no longer exists", "invalidated")
      return
    }
    val cipher = try {
      Cipher.getInstance(TRANSFORMATION).apply {
        init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, decode(args.iv)))
      }
    } catch (e: KeyPermanentlyInvalidatedException) {
      deleteKey()
      invoke.reject("The biometrics on this device changed", "invalidated")
      return
    } catch (e: Exception) {
      invoke.reject("Could not use the biometric key: ${e.message}", "failed")
      return
    }
    authenticate(invoke, args.prompt, cipher) { unlocked ->
      JSObject().apply { put("secret", encode(unlocked.doFinal(decode(args.data)))) }
    }
  }

  @Command
  fun forget(invoke: Invoke) {
    try {
      deleteKey()
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject("Could not delete the biometric key: ${e.message}", "failed")
    }
  }

  private fun authenticate(invoke: Invoke, text: PromptText, cipher: Cipher, use: (Cipher) -> JSObject) {
    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        val unlocked = result.cryptoObject?.cipher
        if (unlocked == null) {
          invoke.reject("The biometric check returned no key", "failed")
          return
        }
        try {
          invoke.resolve(use(unlocked))
        } catch (e: Exception) {
          invoke.reject("The biometric key could not be used: ${e.message}", "failed")
        }
      }

      override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
        val code = when (errorCode) {
          BiometricPrompt.ERROR_USER_CANCELED,
          BiometricPrompt.ERROR_NEGATIVE_BUTTON,
          BiometricPrompt.ERROR_CANCELED -> "cancelled"
          BiometricPrompt.ERROR_LOCKOUT,
          BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "lockout"
          else -> "failed"
        }
        invoke.reject(errString.toString(), code)
      }
      // A finger that does not match keeps the prompt open for another try.
    }
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle(text.title)
      .setNegativeButtonText(text.cancel)
      .setAllowedAuthenticators(BIOMETRIC_STRONG)
      .setConfirmationRequired(false)
      .build()
    activity.runOnUiThread {
      val host = activity as FragmentActivity
      // Once the activity has saved its state (the app went to the background),
      // BiometricPrompt silently refuses to show and never calls back.
      if (host.supportFragmentManager.isStateSaved) {
        invoke.reject("The app is in the background", "cancelled")
        return@runOnUiThread
      }
      try {
        BiometricPrompt(host, ContextCompat.getMainExecutor(activity), callback)
          .authenticate(info, BiometricPrompt.CryptoObject(cipher))
      } catch (e: Exception) {
        invoke.reject("Could not show the biometric prompt: ${e.message}", "failed")
      }
    }
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun deleteKey() {
    val store = keyStore()
    if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS)
  }

  private fun createKey(): SecretKey {
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setUserAuthenticationRequired(true)
      .setInvalidatedByBiometricEnrollment(true)
      .apply {
        // Every use needs its own biometric check, never the device PIN.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        }
      }
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
      .apply { init(spec) }
      .generateKey()
  }

  private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

  private fun decode(text: String): ByteArray = Base64.decode(text, Base64.NO_WRAP)
}
