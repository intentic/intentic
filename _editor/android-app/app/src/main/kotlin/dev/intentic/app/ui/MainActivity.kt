package dev.intentic.app.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewTreeObserver
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import dev.intentic.app.BuildConfig
import dev.intentic.app.auth.BrowserSignIn
import dev.intentic.app.auth.SignInView
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.newagent.Ask
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.newagent.NewAgentSheet
import dev.intentic.app.shell.Shell
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.web.AgentLink
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebScreen
import dev.intentic.app.web.sandboxOfSegment
import java.io.File

/**
 * The app's one launcher activity: the sign-in screen while the core says nobody is signed in, the [Shell] once someone
 * is (the board, the web tabs and More under the dock, redesign area 3). It is the [WebScreen] of the shell's web
 * tabs and places. It is also where the browser's `intentic://auth` link comes back to (singleTask, so the link lands
 * here and the browser tab above it closes), and where a new agent starts (redesign area 6): the New agent sheet over
 * the board ([NewAgentSheet]), from the board's button, a conversation's fork, the launcher's shortcuts, and another
 * app's share.
 */
class MainActivity : ComponentActivity(), WebScreen, NewAgentSheet.Host {
    private lateinit var frame: FrameLayout
    private lateinit var root: FrameLayout
    private lateinit var browser: BrowserSignIn
    private var watching: AutoCloseable? = null
    private var signIn: SignInView? = null
    private var shell: Shell? = null
    private var madeIn = 0
    private var saved: Bundle? = null
    private var chosen: ValueCallback<Array<Uri>>? = null

    private val picker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        chosen?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        chosen = null
    }

    // A link back that arrived before the core had started: it is spent once the core has said who is signed in.
    private var handoff: Pair<String, String>? = null

    // A web link to an agent: opened once someone is signed in, which may be after signing in.
    private var agentLink: AgentLink? = null

    // Redesign area 6: the New agent sheet, built once the board's first frame is up; and what was asked of it (a share,
    // a shortcut, a fork) before it could open, which may be before signing in.
    private var sheet: NewAgentSheet? = null
    private var asked: Ask? = null
    private var askedRaw: Intent? = null

    // Whether this activity's first frame is up: what was asked before it is in that frame, not slid in after.
    private var drawn = false

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        Looks.apply(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        // The shell fades its screens out under the dock and the system's buttons itself (Shell's foot): the system's own
        // scrim over the buttons cut a hard band across the cards scrolling under them.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        super.onCreate(savedInstanceState)
        madeIn = Looks.generation
        saved = savedInstanceState
        browser = BrowserSignIn(File(noBackupFilesDir, "browser-sign-in"), BuildConfig.WEB_URL)
        frame = FrameLayout(this)
        // The keyboard shrinks the screen, except while the New agent sheet is up: the sheet rides the keyboard itself,
        // and the board under it is not laid out again.
        ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
            val typing = if (sheet?.showing == true) 0 else insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            if (view.paddingBottom != typing) view.setPadding(0, 0, 0, typing)
            insets
        }
        root = FrameLayout(this).apply { addView(frame, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)) }
        Ui(this).ground(this)
        setContentView(root)
        frame.post { drawn = true }
        holdStartingWindow()
        // A share that waited for a sign-in, kept across the activity being made again.
        savedInstanceState?.let { state ->
            androidx.core.os.BundleCompat.getParcelable(state, ASKED, Intent::class.java)?.let { kept -> asked = NewAgent.ask(kept, this)?.also { askedRaw = kept } }
        }
        watching = AppState.watch(::render)
        // Not again for the same link when the activity is only being remade, or reopened from Recents.
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
            arrived(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // The share's sender (its referrer) is read from the intent the activity holds.
        setIntent(intent)
        arrived(intent)
    }

    override fun onStart() {
        super.onStart()
        shell?.started(true)
    }

    override fun onStop() {
        shell?.started(false)
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        shell?.save(outState)
        askedRaw?.let { outState.putParcelable(ASKED, it) }
    }

    override fun onDestroy() {
        watching?.close()
        chosen?.onReceiveValue(null)
        shell?.detachWeb()
        super.onDestroy()
    }

    /**
     * Keeps the system's starting window up until the core has said who is signed in, so neither screen flashes past
     * the other. The core says so within milliseconds of starting; past [HOLD_MS] the window is let go regardless.
     */
    private fun holdStartingWindow() {
        val since = SystemClock.uptimeMillis()
        frame.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                val known = AppState.snapshot.session != null || AppState.snapshot.failure != null
                if (known || SystemClock.uptimeMillis() - since > HOLD_MS) {
                    frame.viewTreeObserver.removeOnPreDrawListener(this)
                    return true
                }
                return false
            }
        })
    }

    private fun render(snapshot: Snapshot) {
        val failure = snapshot.failure
        when {
            failure != null -> {
                val ui = Ui(this)
                show(ui.body(failure).apply {
                    gravity = Gravity.CENTER
                    setPadding(ui.dp(32), 0, ui.dp(32), 0)
                })
            }
            snapshot.session is SessionState.SignedIn -> {
                signIn = null
                handoff = null
                val shown = shell ?: Shell(this, this, ::openAgent, ::newAgent, ::signOut, { sheet() }).also {
                    shell = it
                    it.restore(saved)
                    saved = null
                    show(it)
                    it.started(lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
                }
                shown.render(snapshot)
                agentLink?.let { link ->
                    agentLink = null
                    openLink(link, snapshot)
                }
                asked?.let { ask ->
                    asked = null
                    askedRaw = null
                    // Up in the board's first frame when the app opened for it; slid up over a board already shown.
                    sheet().open(ask, animate = drawn)
                    // A start for the sheet (a share, a shortcut) is in use once the frame with the sheet is up.
                    if (!drawn) frame.post { reportFullyDrawn() }
                }
            }
            snapshot.session is SessionState.SignedOut -> {
                shell?.let {
                    it.started(false)
                    it.detachWeb()
                }
                shell = null
                // The sheet was the last account's: its draft and files with it.
                sheet?.let(root::removeView)
                sheet = null
                val shown = signIn ?: SignInView(this, browser).also { signIn = it; show(it) }
                handoff?.let { (id, verifier) ->
                    handoff = null
                    shown.redeem(id, verifier)
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        Looks.refresh(this, madeIn)
        shell?.resumed()
    }

    // --- The shell's web tabs and places (WebScreen) ------------------------------------------------------------------

    override val activity: ComponentActivity get() = this

    override fun routed(path: String, title: String, canGoBack: Boolean) {
        shell?.routed(path, title, canGoBack)
    }

    override fun choose(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) {
        chosen?.onReceiveValue(null)
        chosen = callback
        try {
            picker.launch(params.createIntent())
        } catch (error: ActivityNotFoundException) {
            chosen = null
            callback.onReceiveValue(null)
        }
    }

    override fun pageGone() {
        shell?.pageGone()
    }

    override fun home(): Boolean = shell?.home() ?: false

    private fun show(view: View) {
        frame.removeAllViews()
        frame.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    /**
     * `intentic://auth?handoff=…&state=…`: the browser's sign-in coming back; a web link to an agent; or the New agent
     * sheet, asked for by a share, a shortcut or another screen, opened once someone is signed in.
     */
    private fun arrived(intent: Intent?) {
        intent?.let { NewAgent.ask(it, this) }?.let { ask ->
            asked = ask
            askedRaw = intent.takeIf { ask.files.isNotEmpty() || it.action == Intent.ACTION_SEND || it.action == Intent.ACTION_SEND_MULTIPLE }
            render(AppState.snapshot)
            return
        }
        val link: Uri = intent?.data ?: return
        AgentLink.of(link.toString(), BuildConfig.WEB_URL)?.let {
            agentLink = it
            render(AppState.snapshot)
            return
        }
        if (link.scheme != "intentic" || link.host != "auth") {
            return
        }
        val id = link.getQueryParameter("handoff")
        val verifier = browser.finish(link.getQueryParameter("state"))
        if (id == null || verifier == null) {
            Log.w(TAG, "dropped a sign-in link this app did not ask for, or asked too long ago")
            return
        }
        handoff = id to verifier
        render(AppState.snapshot)
    }

    // The agent's conversation, natively, on the sandbox the link names (the core takes requests in order, so the
    // conversation opens on it); a page or the changes go over it on the shared WebView, Back returning to it. A web
    // address names the sandbox by its name and the tail of its id (web/SandboxSegment.kt), read back to its id here.
    private fun openLink(link: AgentLink, snapshot: Snapshot) {
        val sandbox = link.sandbox?.let { named -> sandboxOfSegment(named, snapshot.sandboxes)?.id ?: named } ?: snapshot.open
        if (sandbox != null && sandbox != snapshot.open) {
            Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = sandbox)))
        }
        val conversation = ConversationActivity.intent(this, link.agent)
        val agent = Uri.encode(link.agent)
        val over = when {
            link.page != null -> "/agents/$agent/pages/${Uri.encode(link.page)}"
            link.changes -> "/agents/$agent?view=changes"
            else -> null
        }
        if (over == null) {
            startActivity(conversation)
        } else {
            startActivities(arrayOf(conversation, WebActivity.intent(this, WebActivity.onSandbox(over, sandbox))))
        }
    }

    // The one place a card opens: its conversation, native.
    private fun openAgent(card: BoardCard) = startActivity(ConversationActivity.intent(this, card.id))

    // The board's "New agent": the sheet over the board (redesign area 6).
    private fun newAgent() = sheet().open()

    // --- Redesign area 6: the New agent sheet (NewAgentSheet.Host) ----------------------------------------------------

    // Built by the shell's idle pieces once the board's first frame is up, or at once when asked for before that.
    private fun sheet(): NewAgentSheet =
        sheet ?: NewAgentSheet(this, this).also {
            sheet = it
            root.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }

    override fun sheetShown(up: Boolean) {
        shell?.sheetShown(up)
        // Up: the board stops shrinking for the keyboard (asked again only if it had already shrunk for it).
        if (!up || frame.paddingBottom != 0) frame.requestApplyInsets()
    }

    override fun reveal(agent: String) {
        shell?.reveal(agent)
    }

    override fun say(text: String) {
        shell?.say(text)
    }

    override fun cardTop(): Int? = shell?.cardTop()

    private fun signOut() = Calls.send(Request.SignOut)

    private companion object {
        const val TAG = "MainActivity"
        const val HOLD_MS = 2_000L
        const val ASKED = "newAgent.asked"
    }
}
