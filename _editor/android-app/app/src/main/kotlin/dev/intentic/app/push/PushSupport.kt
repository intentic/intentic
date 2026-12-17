package dev.intentic.app.push

import android.app.Application
import android.os.SystemClock
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import android.os.Looper
import com.google.android.gms.tasks.Tasks
import com.google.firebase.messaging.FirebaseMessaging
import dev.intentic.app.BuildConfig
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestRegisterPushInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.AppState

/**
 * Notifications through Firebase Messaging, configured from BuildConfig (the app's Firebase identifiers, in
 * build.gradle.kts), not a google-services.json; a build with the API key blanked out starts no Firebase at all. The
 * token is registered by the core on the platform's relay and on every sandbox (`RegisterPush`), once signed in and
 * again whenever the list of sandboxes changes; the core skips a sandbox it already registered under the same token.
 * What a notification shows and answers is `NotifyService`, `Shade` and `AnswerReceiver`.
 */
object PushSupport {
    @Volatile private var token: String? = null
    private var registeredFor: Pair<String, Set<String>>? = null
    // The registration that last failed, and when (elapsedRealtime). A sandbox asleep refuses it until something wakes
    // it, and every change of the app's state asked all of them again, through the platform and each daemon: on a phone
    // with eight sandboxes asleep, every few seconds (2026-12-16). Asked again a minute on, or as soon as the list changes.
    private var failedFor: Pair<String, Set<String>>? = null
    private var failedAt = 0L

    val configured: Boolean get() = BuildConfig.FCM_API_KEY.isNotBlank()

    fun init(app: Application) {
        if (!configured) {
            return
        }
        // Redesign area 7: a waiting notification goes once its ask is answered elsewhere, and the leave to notify is
        // asked when an agent first waits on the person.
        Settle.watch(app)
        NotifyPermission.watch(app)
        try {
            if (FirebaseApp.getApps(app).isEmpty()) {
                FirebaseApp.initializeApp(
                    app,
                    FirebaseOptions.Builder()
                        .setApiKey(BuildConfig.FCM_API_KEY)
                        .setApplicationId(BuildConfig.FCM_APP_ID)
                        .setProjectId(BuildConfig.FCM_PROJECT_ID)
                        .setGcmSenderId(BuildConfig.FCM_SENDER_ID)
                        .build(),
                )
            }
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (task.isSuccessful) tokenIs(task.result) else Log.w(TAG, "no push token", task.exception)
            }
            AppState.watch { register() }
        } catch (error: RuntimeException) {
            Log.w(TAG, "Firebase did not start; this phone gets no notifications", error)
        }
    }

    /**
     * The token as this phone's facts report it to a sandbox it is paired with as a tool (`facts.wake.fcm`), which the
     * sandbox wakes it with through the relay. The facts are read on the link's worker thread, possibly in a process a
     * wake just started, so that thread waits a moment for Firebase rather than say the phone cannot be woken.
     */
    fun wakeToken(): String? {
        token?.let { return it }
        if (!configured || Looper.myLooper() == Looper.getMainLooper()) {
            return null
        }
        return try {
            Tasks.await(FirebaseMessaging.getInstance().token, WAKE_TOKEN_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        } catch (error: Exception) {
            Log.w(TAG, "no push token for the phone's facts", error)
            null
        }
    }

    /** A token, new or rotated (Firebase's `onNewToken`). */
    fun tokenIs(next: String) {
        token = next
        register()
    }

    @Synchronized
    private fun register() {
        val token = token ?: return
        val snapshot = AppState.snapshot
        if (snapshot.session !is SessionState.SignedIn || snapshot.sandboxes.isEmpty()) {
            return
        }
        val target = token to snapshot.sandboxes.map { it.id }.toSet()
        if (registeredFor == target) {
            return
        }
        if (failedFor == target && SystemClock.elapsedRealtime() - failedAt < RETRY_MS) {
            return
        }
        registeredFor = target
        Calls.send(Request.RegisterPush(RequestRegisterPushInner(token = token))) { outcome ->
            if (outcome is Outcome.Failed) {
                Log.w(TAG, "push registration: ${outcome.content.message}")
                synchronized(this) {
                    registeredFor = null
                    failedFor = target
                    failedAt = SystemClock.elapsedRealtime()
                }
            }
        }
    }

    private const val TAG = "IntenticPush"
    private const val RETRY_MS = 60_000L
    private const val WAKE_TOKEN_MS = 5_000L
}
