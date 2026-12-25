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
import dev.intentic.app.state.AppState

/**
 * Notifications through Firebase Messaging, configured from BuildConfig (the app's Firebase identifiers, in
 * build.gradle.kts), not a google-services.json; a build with the API key blanked out starts no Firebase at all. The
 * token is registered by the core on the platform's relay and on every sandbox (`RegisterPush`), once signed in and
 * again whenever the list of sandboxes changes; the core skips a sandbox it already registered under the same token, and
 * takes the phone off the relay as the person signs out.
 * What a notification shows and answers is `NotifyService`, `Shade` and `AnswerReceiver`.
 */
object PushSupport {
    @Volatile private var token: String? = null
    private val registering = Registering()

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

    private fun register() {
        val target = registering.due(token, AppState.snapshot, SystemClock.elapsedRealtime()) ?: return
        Calls.send(Request.RegisterPush(RequestRegisterPushInner(token = target.token))) { outcome ->
            if (outcome is Outcome.Failed) {
                Log.w(TAG, "push registration: ${outcome.content.message}")
                registering.failed(target, SystemClock.elapsedRealtime())
            }
        }
    }

    private const val TAG = "IntenticPush"
    private const val WAKE_TOKEN_MS = 5_000L
}
