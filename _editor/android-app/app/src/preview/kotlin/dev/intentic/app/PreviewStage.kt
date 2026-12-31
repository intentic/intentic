package dev.intentic.app

import android.app.Activity
import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventLinkInner
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.LinkStateReconnectingInner
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeSessionDefaultsInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Looks
import java.util.Locale

/**
 * Debug builds only: what a phone's own settings and hands would do to a screen, for this app alone and with no setting
 * changed. Every Preview activity takes `--ef font 2.0` (the size of text), `--ez rtl true` (the layout from the right),
 * `--es lang de` (the language), `--es theme light` (or `dark`) and `--es turn landscape` (or `portrait`), and the
 * screens it opens wear them; `--es keys list` (or `one`, `none`) is what recovery keys the phone keeps (PreviewKeys).
 *
 * To an app already open: `adb shell am broadcast -p dev.intentic.app.debug -a dev.intentic.app.STAGE --es turn landscape`
 * turns the screen in front, and `--es link lost` (or `live`) says the open sandbox's link so.
 */
internal object PreviewStage : Application.ActivityLifecycleCallbacks {
    private const val ACTION = "dev.intentic.app.STAGE"
    private const val RETRY_MS = 4_000u

    private var turn: String? = null
    private var set = false
    private var front: Activity? = null
    private var kept: AutoCloseable? = null

    /**
     * Takes the extras of [activity], a preview; to call first thing in its onCreate. One that is a screen itself was made
     * before it could wear them, and is made again.
     */
    fun from(activity: Activity) {
        val intent = activity.intent
        // The last preview's own: this one says other sandboxes, or none.
        kept?.close()
        kept = null
        turn = intent.getStringExtra("turn") ?: turn
        turnTo(activity, turn)
        // The recovery keys kept while it shows (PreviewKeys): the build's own unless it names some.
        PreviewKeys.stand(activity, intent.getStringExtra("keys"))
        if (!set) {
            set = true
            activity.application.registerActivityLifecycleCallbacks(this)
            front = activity
            ContextCompat.registerReceiver(activity.application, Told, IntentFilter(ACTION), ContextCompat.RECEIVER_EXPORTED)
        }
        val font = intent.getFloatExtra("font", 1f)
        val rtl = intent.getBooleanExtra("rtl", false)
        val lang = intent.getStringExtra("lang")
        val worn = if (font == 1f && !rtl && lang == null) null else Configuration().apply {
            fontScale = font
            if (lang != null) setLocale(Locale.forLanguageTag(lang))
            if (rtl) setLayoutDirection(Locale.forLanguageTag("ar"))
        }
        val dressed = Looks.generation
        intent.getStringExtra("theme")?.let { Looks.choose(it, null) }
        if (worn == Looks.trial && dressed == Looks.generation) return
        Looks.trial = worn
        if (activity is ConversationActivity) activity.recreate()
    }

    /**
     * Says [sandboxes] again each time the core says the account has none, which it does of a signed-out one whenever it
     * comes to it: until the next preview.
     */
    fun keep(sandboxes: Event.Sandboxes) {
        kept?.close()
        kept = AppState.watch { said ->
            if (said.session is SessionState.SignedIn && said.sandboxes.isEmpty()) Handler(Looper.getMainLooper()).post { AppState.apply(sandboxes) }
        }
    }

    /**
     * How the preview's sandbox answers for work nobody answered for: `hands-off` lands it by itself, `unsaid` has not
     * said, and any other holds it for a press.
     */
    fun defaults(mode: String?): Outcome = Outcome.SessionDefaults(OutcomeSessionDefaultsInner(
        landsByDefault = (mode == "hands-off").takeIf { mode != "unsaid" }, proceedsByDefault = false,
    ))

    /** Whether it says so, and all the rest, in the web's plain words. */
    fun handsOff(mode: String?): Boolean = mode == "hands-off"

    private fun turnTo(activity: Activity, way: String?) {
        activity.requestedOrientation = when (way) {
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            else -> return
        }
    }

    private object Told : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            intent.getStringExtra("turn")?.let { way ->
                turn = way
                front?.let { turnTo(it, way) }
            }
            val sandbox = AppState.snapshot.open ?: return
            val link = when (intent.getStringExtra("link")) {
                "lost" -> LinkState.Reconnecting(LinkStateReconnectingInner(retryInMs = RETRY_MS))
                "live" -> LinkState.Live
                else -> return
            }
            AppState.apply(Event.Link(EventLinkInner(sandbox = sandbox, state = link)))
        }
    }

    override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) = turnTo(activity, turn)

    override fun onActivityResumed(activity: Activity) {
        front = activity
    }

    override fun onActivityDestroyed(activity: Activity) {
        if (front === activity) front = null
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
}
