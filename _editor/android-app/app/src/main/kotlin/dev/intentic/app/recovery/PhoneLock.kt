package dev.intentic.app.recovery

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import java.util.concurrent.atomic.AtomicInteger

/**
 * The phone's own lock in front of a kept recovery key: its fingerprint, face, PIN, pattern or password, whichever the person
 * uses, on Android's own screen. A phone with no lock has nothing to ask, and shows the key at once.
 *
 * It guards the showing, not the file: the key that wraps the file asks for nothing (secret/KeystoreKey.kt says why). What
 * it stops is somebody else holding the phone unlocked, and an agent opening this screen; none can act in this app, and
 * none can read it ([dev.intentic.device.platform.Sealed]).
 */
interface PhoneLock {
    /** Whether the phone has a lock to ask. */
    fun has(activity: ComponentActivity): Boolean

    /** Asks for it under [title]; [done] says whether it was given, and why not where Android said more than "cancelled". */
    fun ask(activity: ComponentActivity, title: String, done: (given: Boolean, why: CharSequence?) -> Unit)

    companion object {
        /** The phone's; a preview stands in its own. */
        @Volatile var used: PhoneLock = Android
    }

    object Android : PhoneLock {
        private val asks = AtomicInteger()

        override fun has(activity: ComponentActivity): Boolean = activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

        override fun ask(activity: ComponentActivity, title: String, done: (given: Boolean, why: CharSequence?) -> Unit) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return confirm(activity, title, done)
            val builder = BiometricPrompt.Builder(activity).setTitle(title)
            // A face that is not counted strong opens it, as it opens the phone. Beside the phone's own PIN there is no way back
            // to name: Android draws one.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                builder.setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
            } else {
                @Suppress("DEPRECATION")
                builder.setDeviceCredentialAllowed(true)
            }
            builder.build().authenticate(
                CancellationSignal(),
                activity.mainExecutor,
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done(true, null)

                    override fun onAuthenticationError(code: Int, words: CharSequence) = done(false, words.takeUnless { code in QUIET })
                },
            )
        }

        // Android 8 and 9: the lock screen's own confirmation, which their fingerprint prompt does not offer beside a PIN.
        private fun confirm(activity: ComponentActivity, title: String, done: (given: Boolean, why: CharSequence?) -> Unit) {
            @Suppress("DEPRECATION")
            val asked = activity.getSystemService(KeyguardManager::class.java)?.createConfirmDeviceCredentialIntent(title, null) ?: return done(true, null)
            lateinit var launcher: ActivityResultLauncher<android.content.Intent>
            launcher = activity.activityResultRegistry.register("phone-lock-${asks.incrementAndGet()}", ActivityResultContracts.StartActivityForResult()) { result ->
                launcher.unregister()
                done(result.resultCode == Activity.RESULT_OK, null)
            }
            launcher.launch(asked)
        }

        // Turned away by the person, or by the screen going: nothing to say about it.
        private val QUIET = setOf(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED)
    }
}
