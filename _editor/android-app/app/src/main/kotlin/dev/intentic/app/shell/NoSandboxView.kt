package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.recovery.KeysPress
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.offline
import dev.intentic.app.ui.padForBars

/** What the screen of an account with no sandbox to open has to say. */
sealed interface NoSandbox {
    /** The account has none: what one is, and the press that makes it. */
    data object None : NoSandbox

    /** A setup of the person's own was begun and never finished ([sandbox], the first of them): it is offered by name. */
    data class Unfinished(val sandbox: SandboxRow) : NoSandbox

    /** The platform has not said whether the account has any. */
    data object Unread : NoSandbox

    companion object {
        /** Null while a sandbox is open. */
        fun of(snapshot: Snapshot): NoSandbox? =
            when {
                snapshot.open != null -> null
                snapshot.unread -> Unread
                else -> snapshot.sandboxes.firstOrNull(SandboxRow::unfinished)?.let(::Unfinished) ?: None
            }
    }
}

/**
 * What the shell shows in the board's place while no sandbox is open (the web's `HomeNoSandbox.vue`, without its figure):
 * nothing under the dock works without one, so this is the one screen, and making a sandbox its one step. Making and
 * finishing are the web's own dialog, in the shell's web pane. A sandbox made elsewhere meanwhile opens by itself when
 * the app is next looked at; a pull asks at once. Whose account it is stands at the foot: the wrong one is the other
 * reason to see this. Above it, while this phone keeps any, the recovery keys of PCs, which need no sandbox.
 */
@SuppressLint("ViewConstructor")
class NoSandboxView(context: Context, private val place: (path: String, title: String) -> Unit, private val account: () -> Unit) : SwipeRefreshLayout(context) {
    private val ui = Ui(context)
    private val title = ui.title("").apply { gravity = Gravity.CENTER }
    private val line = ui.text(context.getString(R.string.home_first_run_line), Ui.Type.LEAD).apply {
        ui.onGround(this)
        gravity = Gravity.CENTER
        breakStrategy = android.text.Layout.BREAK_STRATEGY_BALANCED
    }
    private val presses = ui.column()
    private val trouble = ui.text("", Ui.Type.BODY, R.color.danger).apply {
        gravity = Gravity.CENTER
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val whose = ui.button("", Ui.Tier.QUIET) { account() }
    private var drawn: NoSandbox? = null
    private var network: ConnectivityManager.NetworkCallback? = null

    init {
        background = ui.dusk(this)
        setColorSchemeColors(ui.color(R.color.accent))
        setProgressBackgroundColorSchemeColor(ui.color(R.color.overlay))
        setOnRefreshListener(::ask)
        val content = ui.column(rest(), title, line, ui.spaced(presses, top = 24), ui.spaced(trouble, top = 12), rest(), KeysPress.on(ui), whose)
        content.gravity = Gravity.CENTER_HORIZONTAL
        content.setPadding(ui.dp(32), ui.dp(24), ui.dp(32), ui.dp(8))
        addView(ScrollView(context).apply {
            padForBars()
            isFillViewport = true
            // Focused as a whole by a keyboard's keys, the system would wash the entire screen in its highlight.
            defaultFocusHighlightEnabled = false
            addView(content)
        })
    }

    fun render(snapshot: Snapshot) {
        val email = (snapshot.session as? SessionState.SignedIn)?.content?.email.orEmpty()
        whose.text = email
        whose.contentDescription = "${context.getString(R.string.shell_words_account)}, $email"
        val now = NoSandbox.of(snapshot) ?: return
        if (now != drawn) draw(now)
    }

    private fun draw(now: NoSandbox) {
        drawn = now
        trouble.visibility = View.GONE
        line.visibility = if (now == NoSandbox.Unread) View.GONE else View.VISIBLE
        title.text = if (now == NoSandbox.Unread) context.getString(unreached()) else context.getString(R.string.home_first_run_title)
        presses.removeAllViews()
        when (now) {
            NoSandbox.Unread -> press(context.getString(R.string.ui_action_try_again), Ui.Tier.ACCENT, ::ask)
            NoSandbox.None -> create(Ui.Tier.ACCENT)
            is NoSandbox.Unfinished -> {
                val finish = context.getString(R.string.home_first_run_finish, now.sandbox.name)
                press(finish, Ui.Tier.ACCENT) { place(finishing(now.sandbox.id), finish) }
                create(Ui.Tier.BORING)
            }
        }
        listen(now == NoSandbox.Unread && isAttachedToWindow)
    }

    private fun create(tier: Ui.Tier) {
        val words = context.getString(R.string.home_first_run_create)
        press(words, tier) { place(CREATE, words) }
    }

    private fun press(words: String, tier: Ui.Tier, run: () -> Unit) {
        val button: TextView = ui.button(words, tier, wide = true, onClick = run)
        presses.addView(ui.spaced(button, top = if (presses.childCount == 0) 0 else 4))
    }

    // The sandboxes again, from a pull or a press; the shell goes on by itself when there is one to open.
    private fun ask() {
        isRefreshing = true
        Calls.send(Request.RefreshSandboxes) { outcome ->
            isRefreshing = false
            val failed = outcome is Outcome.Failed
            if (drawn == NoSandbox.Unread) {
                if (failed) title.text = context.getString(unreached())
            } else {
                trouble.text = if (failed) context.getString(unreached()) else ""
                trouble.visibility = if (failed) View.VISIBLE else View.GONE
            }
        }
    }

    private fun unreached(): Int = if (context.offline()) R.string.sandbox_diagnosis_offline_title else R.string.sandbox_diagnosis_platform_down_title

    // A list that could not be read is asked for again as soon as this phone is on a network.
    private fun listen(on: Boolean) {
        val connections = context.getSystemService(ConnectivityManager::class.java) ?: return
        network?.let(connections::unregisterNetworkCallback)
        network = null
        if (!on) return
        network = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = ask()
        }.also { connections.registerDefaultNetworkCallback(it, Handler(Looper.getMainLooper())) }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        listen(drawn == NoSandbox.Unread)
    }

    override fun onDetachedFromWindow() {
        listen(false)
        super.onDetachedFromWindow()
    }

    private fun rest() = View(context).apply { layoutParams = LinearLayout.LayoutParams(0, 0, 1f) }

    companion object {
        /** Home's dialog that makes a sandbox. */
        private const val CREATE = "/home?add=sandbox"

        /** The same, taking up the setup of [sandbox] where it was left (the web's `finishOnHome.ts`). */
        internal fun finishing(sandbox: String): String = "$CREATE&finish=${java.net.URLEncoder.encode(sandbox, "UTF-8")}"
    }
}
