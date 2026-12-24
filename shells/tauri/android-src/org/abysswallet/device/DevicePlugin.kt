package org.abysswallet.device

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import android.webkit.WebView
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class SealArgs {
    lateinit var id: String
}

@InvokeArg
class OpenArgs {
    lateinit var id: String
    lateinit var sealed: String
}

@InvokeArg
class CopyArgs {
    lateinit var text: String
}

@InvokeArg
class WatchArgs {
    lateinit var node: String
    lateinit var marks: Array<String>
    var height: Long = 0
}

@InvokeArg
class TorArgs {
    var on: Boolean = false
}

private const val NOTICES = "notices"

/**
 * What the wallet needs from Android and a web view cannot give: a secret that
 * only a fingerprint or face opens, and a Tor proxy for the page's requests.
 */
@TauriPlugin(
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = NOTICES)],
)
class DevicePlugin(private val activity: Activity) : Plugin(activity) {

    // --- Fingerprint -------------------------------------------------------

    /** Whether a fingerprint or face good enough to guard a key is enrolled. */
    @Command
    fun biometricAvailable(invoke: Invoke) {
        val available = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            activity.getSystemService(BiometricManager::class.java)
                .canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
        invoke.resolve(JSObject().put("available", available))
    }

    /**
     * Makes a random secret and seals it under a new key of the phone's secure
     * hardware, which works only right after a fingerprint. Gives both back:
     * the wallet wraps its own key with the secret, and stores the sealed form.
     */
    @Command
    fun biometricSeal(invoke: Invoke) {
        val args = invoke.parseArgs(SealArgs::class.java)
        guarded(invoke) {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, createKey(args.id))
            ask(invoke, cipher) { unlocked ->
                val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }
                val sealed = unlocked.iv + unlocked.doFinal(secret)
                invoke.resolve(
                    JSObject().put("secret", encode(secret)).put("sealed", encode(sealed)),
                )
                secret.fill(0)
            }
        }
    }

    /** Opens what `biometricSeal` sealed, after a fingerprint. */
    @Command
    fun biometricOpen(invoke: Invoke) {
        val args = invoke.parseArgs(OpenArgs::class.java)
        guarded(invoke) {
            val key = keyStore().getKey(alias(args.id), null) as SecretKey?
            if (key == null) {
                invoke.reject(KEY_GONE)
                return@guarded
            }
            val sealed = Base64.decode(args.sealed, Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV_LENGTH))
            ask(invoke, cipher) { unlocked ->
                val secret = unlocked.doFinal(sealed, IV_LENGTH, sealed.size - IV_LENGTH)
                invoke.resolve(JSObject().put("secret", encode(secret)))
                secret.fill(0)
            }
        }
    }

    @Command
    fun biometricForget(invoke: Invoke) {
        val args = invoke.parseArgs(SealArgs::class.java)
        guarded(invoke) {
            keyStore().deleteEntry(alias(args.id))
            invoke.resolve()
        }
    }

    private fun guarded(invoke: Invoke, work: () -> Unit) {
        try {
            work()
        } catch (_: KeyPermanentlyInvalidatedException) {
            // Android erases the key when a fingerprint is added.
            invoke.reject(KEY_GONE)
        } catch (e: Exception) {
            invoke.reject("The fingerprint key could not be used: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun ask(invoke: Invoke, cipher: Cipher, then: (Cipher) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            invoke.reject("Fingerprint unlock needs Android 11 or later.")
            return
        }
        val executor = activity.mainExecutor
        val prompt = BiometricPrompt.Builder(activity)
            .setTitle("Confirm it is you")
            // Never the phone's PIN: that screen hides the app, which locks it.
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .setNegativeButton("Use the password", executor) { _, _ -> invoke.reject(CANCELLED) }
            .build()
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                // The fingerprint has just unlocked this very cipher.
                guarded(invoke) { then(cipher) }
            }

            override fun onAuthenticationError(code: Int, message: CharSequence) {
                val cancelled = code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED ||
                    code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED
                invoke.reject(if (cancelled) CANCELLED else message.toString())
            }
        }
        val crypto = BiometricPrompt.CryptoObject(cipher)
        activity.runOnUiThread {
            prompt.authenticate(crypto, CancellationSignal(), executor, callback)
        }
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun alias(id: String) = "wallet-unlock-$id"

    private fun createKey(id: String): SecretKey = try {
        createKey(id, strongBox = true)
    } catch (_: StrongBoxUnavailableException) {
        createKey(id, strongBox = false)
    }

    private fun createKey(id: String, strongBox: Boolean): SecretKey {
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder(alias(id), purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        // 0 seconds: one fingerprint, one use.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            spec.setIsStrongBoxBacked(strongBox)
        }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
            .apply { init(spec.build()) }
            .generateKey()
    }

    // --- Clipboard ---------------------------------------------------------

    private val main = Handler(Looper.getMainLooper())
    private val clipboard
        get() = activity.getSystemService(ClipboardManager::class.java)
    private val clearCopy = Runnable { runCatching { clearSecret() } }

    /**
     * Copies a secret marked as one, so Android shows no preview of it and
     * keyboards keep no history of it, and clears the clipboard after a
     * minute.
     */
    @Command
    fun copySecret(invoke: Invoke) {
        val text = invoke.parseArgs(CopyArgs::class.java).text
        activity.runOnUiThread {
            try {
                val clip = ClipData.newPlainText(SECRET_CLIP, text)
                clip.description.extras = PersistableBundle().apply { putBoolean(SENSITIVE, true) }
                clipboard.setPrimaryClip(clip)
                main.removeCallbacks(clearCopy)
                main.postDelayed(clearCopy, CLIP_LIFE_MS)
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("The words could not be copied: ${e.message}")
            }
        }
    }

    private fun clearSecret() {
        // Behind another app Android does not say what the clipboard holds: it is cleared all the same.
        val label = clipboard.primaryClipDescription?.label
        if (label == null || label.toString() == SECRET_CLIP) clipboard.clearPrimaryClip()
    }

    // --- Tor ---------------------------------------------------------------

    private val preferences
        get() = activity.getSharedPreferences("device", Context.MODE_PRIVATE)

    /**
     * Sends everything the page fetches through Orbot's SOCKS port, or stops.
     * There is no way around the proxy: with Orbot off, requests fail.
     * The page's own files are served inside the app and are not affected.
     */
    private fun route(on: Boolean, done: () -> Unit) {
        val controller = ProxyController.getInstance()
        val executor = activity.mainExecutor
        if (on) {
            val proxy = ProxyConfig.Builder().addProxyRule(ORBOT).build()
            controller.setProxyOverride(proxy, executor) { done() }
        } else {
            controller.clearProxyOverride(executor) { done() }
        }
    }

    private fun torAnswer() = JSObject()
        .put("supported", WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE))
        .put("on", preferences.getBoolean(TOR, false))

    /**
     * Puts the saved choice in force, and answers once it is. The page asks
     * at start, before its first request to a node.
     */
    @Command
    fun torApply(invoke: Invoke) {
        val on = preferences.getBoolean(TOR, false)
        if (!on) {
            invoke.resolve(torAnswer())
            return
        }
        activity.runOnUiThread {
            try {
                route(true) { invoke.resolve(torAnswer()) }
            } catch (e: Exception) {
                invoke.reject("Tor is on, but the proxy could not be set: ${e.message}")
            }
        }
    }

    @Command
    fun torSet(invoke: Invoke) {
        val on = invoke.parseArgs(TorArgs::class.java).on
        // Off is kept first: a proxy that cannot be used must not keep the app from starting.
        if (!on) preferences.edit().putBoolean(TOR, false).commit()
        if (!on && !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            invoke.resolve(torAnswer())
            return
        }
        activity.runOnUiThread {
            try {
                route(on) {
                    preferences.edit().putBoolean(TOR, on).commit()
                    invoke.resolve(torAnswer())
                }
            } catch (e: Exception) {
                invoke.reject("The proxy could not be changed: ${e.message}")
            }
        }
    }

    // --- Payments that arrive while the app is closed ----------------------

    private fun watchAnswer() = JSObject()
        .put("on", WatchService.isOn(activity))
        .put("allowed", activity.getSystemService(NotificationManager::class.java).areNotificationsEnabled())

    @Command
    fun watchState(invoke: Invoke) {
        invoke.resolve(watchAnswer())
    }

    /** Asks the person, on Android 13 and later, whether the app may notify them. */
    @Command
    fun watchAllow(invoke: Invoke) {
        val notices = activity.getSystemService(NotificationManager::class.java)
        if (notices.areNotificationsEnabled() || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            invoke.resolve(watchAnswer())
        } else {
            requestPermissionForAlias(NOTICES, invoke, "watchAllowed")
        }
    }

    @PermissionCallback
    fun watchAllowed(invoke: Invoke) {
        invoke.resolve(watchAnswer())
    }

    @Command
    fun watchKeep(invoke: Invoke) {
        val args = invoke.parseArgs(WatchArgs::class.java)
        try {
            WatchService.keep(activity.applicationContext, args.node, args.marks.toList(), args.height)
            invoke.resolve(watchAnswer())
        } catch (e: Exception) {
            invoke.reject("Android did not take the task: ${e.message}")
        }
    }

    @Command
    fun watchForget(invoke: Invoke) {
        WatchService.forget(activity.applicationContext)
        invoke.resolve(watchAnswer())
    }

    override fun load(webView: WebView) {
        // As early as possible; torApply then waits until it is in force.
        if (!preferences.getBoolean(TOR, false)) return
        activity.runOnUiThread { runCatching { route(true) {} } }
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_LENGTH = 12
        const val TOR = "tor"
        const val SECRET_CLIP = "abyss-secret"
        const val SENSITIVE = "android.content.extra.IS_SENSITIVE"
        const val CLIP_LIFE_MS = 60_000L
        const val ORBOT = "socks://127.0.0.1:9050"
        // The page treats a message with "cancel" in it as a choice, not a failure.
        const val CANCELLED = "Cancelled"
        const val KEY_GONE =
            "The phone's fingerprints changed, so Android erased the key. " +
                "Unlock with the password, then set up fingerprint unlock again in Settings, Security."

        fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    }
}
