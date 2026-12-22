package dev.intentic.app.push

import android.Manifest
import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import java.lang.ref.WeakReference

/**
 * Android 13's leave to notify (redesign area 7). Asked the first time an agent of this person's waits on them while the
 * app is in front: the moment the leave is worth something to them, not the first launch. For somebody who has their
 * assistant only, that is once the two have spoken: its answers are what they would be told of. Asked once; More's
 * This phone › Notifications says the state (on, off, blocked) and asks again from a press while Android still lets the
 * app ask, else opens Android's notification settings for it.
 */
object NotifyPermission {
    enum class State { ON, OFF, BLOCKED }

    /** What the Notifications row's press does in each state. */
    enum class Press { ASK, SETTINGS }

    private const val PROMPTS = "prompts"
    private const val ASKED = "notifications-asked"
    private const val KEY = "dev.intentic.app.notify.permission"

    private var front: WeakReference<Activity>? = null

    /**
     * Whether this phone shows the app's notifications: `ON` when Android does (and the build can receive them), `OFF`
     * when they are off but the app may still ask, `BLOCKED` when only Android's settings can turn them on.
     */
    fun decide(sdk: Int, configured: Boolean, enabled: Boolean, granted: Boolean, asked: Boolean, rationale: Boolean): State =
        when {
            enabled && configured -> State.ON
            sdk < Build.VERSION_CODES.TIRAMISU || granted -> State.OFF
            // Not asked yet, or refused once (Android then lets the app explain and ask again): askable.
            !asked || rationale -> State.OFF
            else -> State.BLOCKED
        }

    /** A press asks while Android lets the app ask (13 and up, the leave not yet given), else opens its settings. */
    fun pressFor(sdk: Int, granted: Boolean, state: State): Press =
        if (state == State.OFF && sdk >= Build.VERSION_CODES.TIRAMISU && !granted) Press.ASK else Press.SETTINGS

    /** Some card on [board] waits on [email] (theirs, or nobody's yet) for a plan, a question or a permission. */
    fun waitsOnMe(board: List<BoardCard>?, email: String?): Boolean =
        board.orEmpty().any { card ->
            !card.archived && card.lane == BoardLane.Attention && card.ask != null &&
                (card.owner == null || email == null || card.owner.equals(email, ignoreCase = true))
        }

    /** Something this person would want to be told of has happened. */
    fun worthAsking(snapshot: Snapshot, email: String?): Boolean =
        snapshot.assistant?.opened ?: waitsOnMe(snapshot.board, email)

    fun state(activity: Activity): State =
        decide(
            sdk = Build.VERSION.SDK_INT,
            configured = PushSupport.configured,
            enabled = NotificationManagerCompat.from(activity).areNotificationsEnabled(),
            granted = granted(activity),
            asked = asked(activity),
            rationale = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS),
        )

    /** The Notifications row's press: asks, or opens Android's settings for the app's notifications; [then] after. */
    fun press(activity: ComponentActivity, then: () -> Unit) {
        when (pressFor(Build.VERSION.SDK_INT, granted(activity), state(activity))) {
            Press.ASK -> ask(activity, then)
            Press.SETTINGS -> activity.startActivity(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName),
            )
        }
    }

    /** From the app's start: asks once, the first time it is [worthAsking] while the app is in front. */
    fun watch(app: Application) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || !PushSupport.configured) return
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) {
                front = WeakReference(activity)
                maybeAsk()
            }

            override fun onActivityPaused(activity: Activity) {
                if (front?.get() === activity) front = null
            }

            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
        AppState.watch { maybeAsk() }
    }

    private fun maybeAsk() {
        val activity = front?.get() ?: return
        val snapshot = AppState.snapshot
        val session = snapshot.session as? SessionState.SignedIn ?: return
        // Cheapest first: this runs on every change of the app's state while a screen is in front, and once asked it
        // stops at the first test.
        if (asked(activity) || !worthAsking(snapshot, session.content.email) || granted(activity)) return
        ask(activity) {}
    }

    private fun ask(activity: Activity, then: () -> Unit) {
        activity.getSharedPreferences(PROMPTS, Context.MODE_PRIVATE).edit().putBoolean(ASKED, true).apply()
        if (activity is ComponentActivity) {
            // Registered for this one answer and let go with it, so no screen has to declare it ahead.
            var launcher: androidx.activity.result.ActivityResultLauncher<String>? = null
            launcher = activity.activityResultRegistry.register(KEY, ActivityResultContracts.RequestPermission()) {
                launcher?.unregister()
                then()
            }
            launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
        }
    }

    private fun granted(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    // Shared with the ask the app made at first sign-in before, so a person asked then is not asked again unprompted.
    private fun asked(context: Context): Boolean = context.getSharedPreferences(PROMPTS, Context.MODE_PRIVATE).getBoolean(ASKED, false)
}
