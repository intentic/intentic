package dev.intentic.app.ui

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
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
import androidx.core.util.Consumer
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnAttach
import androidx.core.view.doOnDetach
import androidx.lifecycle.Lifecycle
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.auth.BrowserSignIn
import dev.intentic.app.auth.SignInView
import dev.intentic.app.call.Ring
import dev.intentic.app.call.Ringing
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.conversation.ConversationScreen
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.newagent.Ask
import dev.intentic.app.newagent.HandOver
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.newagent.NewAgentSheet
import dev.intentic.app.newagent.Shortcuts
import dev.intentic.app.shell.AssistantShell
import dev.intentic.app.shell.Overhead
import dev.intentic.app.shell.PinLaunch
import dev.intentic.app.shell.SandboxPin
import dev.intentic.app.shell.Seed
import dev.intentic.app.shell.Shell
import dev.intentic.app.shell.SignOut
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Face
import dev.intentic.app.state.Snapshot
import dev.intentic.app.web.AgentLink
import dev.intentic.app.web.PlaceLink
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebScreen
import dev.intentic.app.web.sandboxOfSegment
import java.io.File

/**
 * The app's one launcher activity: the sign-in screen while the core says nobody is signed in, a shell once someone
 * is. On most sandboxes that is the [Shell] (the board, the web tabs and More under the dock, redesign area 3); on one
 * where the user's access is assistant only it is the [AssistantShell], their one conversation, and which it is follows
 * the open sandbox and what the core last heard of the access there. It is the [WebScreen] of the shell's web
 * tabs and places. It is also where the browser's `intentic://auth` link comes back to (singleTask, so the link lands
 * here and the browser tab above it closes), and where a new agent starts (redesign area 6): the New agent sheet over
 * the board ([NewAgentSheet]), from the board's button, a conversation's fork, the launcher's shortcuts, and another
 * app's share. The assistant-only shell has no agents to start, so there the same go into its conversation's box.
 */
class MainActivity : ComponentActivity(), WebScreen, NewAgentSheet.Host, ConversationScreen.Host {
    private lateinit var frame: FrameLayout
    private lateinit var root: FrameLayout
    private lateinit var over: Overhead
    private lateinit var browser: BrowserSignIn
    private var watching: AutoCloseable? = null
    private var signIn: SignInView? = null
    // One of the two while someone is signed in, never both.
    private var shell: Shell? = null
    private var assistant: AssistantShell? = null
    private var madeIn = 0
    private var saved: Bundle? = null
    private var chosen: ValueCallback<Array<Uri>>? = null

    private val picker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        chosen?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        chosen = null
    }

    // A link back that arrived before the core had started: it is spent once the core has said who is signed in.
    private var handoff: Pair<String, String>? = null

    // One that came back too late to be spent, which the sign-in screen says.
    private var stale = false

    // A web link to an agent: opened once someone is signed in, which may be after signing in.
    private var agentLink: AgentLink? = null

    // Where one of the app's own notifications leads when it is about no conversation, opened as that link is.
    private var placeLink: PlaceLink? = null

    // Kept through sign-in, consumed once the selected sandbox's own shell is on screen.
    private var pin: PinLaunch? = null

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
        over = Overhead(this, Ui(this))
        frame.addView(over, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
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
        frame.post {
            drawn = true
            Looks.starting(this)
        }
        holdStartingWindow()
        // A share that waited for a sign-in, kept across the activity being made again.
        savedInstanceState?.let { state ->
            androidx.core.os.BundleCompat.getParcelable(state, ASKED, Intent::class.java)?.let { kept -> asked = NewAgent.ask(kept, this)?.also { askedRaw = kept } }
        }
        // Not again for the same link when the activity is only being remade, or reopened from Recents.
        val fresh = savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
        val target = if (fresh) SandboxPin.target(intent) else savedInstanceState?.getString(PIN)
        pin = target?.let(::PinLaunch)
        watching = AppState.watch(::render)
        if (fresh && target == null) arrived(intent)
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
        assistant?.save(outState)
        signIn?.save(outState)
        sheet?.let { outState.putBundle(SHEET, it.save()) }
        askedRaw?.let { outState.putParcelable(ASKED, it) }
        pin?.let { outState.putString(PIN, it.id) }
    }

    override fun onDestroy() {
        watching?.close()
        chosen?.onReceiveValue(null)
        shell?.detachWeb()
        assistant?.close(done = isFinishing)
        super.onDestroy()
    }

    /**
     * Keeps the system's starting window up until the core has said who is signed in and which sandbox is open, so no
     * screen flashes past another. The core says so within milliseconds of starting; past [HOLD_MS] the window is let go
     * regardless.
     */
    private fun holdStartingWindow() {
        val since = SystemClock.uptimeMillis()
        frame.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                val snapshot = AppState.snapshot
                val known = (snapshot.settled && pin == null) || snapshot.session is SessionState.SignedOut || snapshot.failure != null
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
                // The sandboxes come a moment after the sign-in, and the open one says which shell: until then what is up
                // stays (the starting window, or the sign-in screen still at work).
                val launch = pin
                if (launch != null && !resolvePin(launch, snapshot)) return
                if (!snapshot.settled) return
                signIn = null
                handoff = null
                stale = false
                val face = snapshot.face
                if (face == Face.WHOLE) renderShell(snapshot) else renderAssistant(snapshot)
                if (launch != null && snapshot.open == launch.id) shell?.fromShortcut()
                agentLink?.let { link ->
                    agentLink = null
                    openLink(link, snapshot)
                }
                placeLink?.let { link ->
                    placeLink = null
                    openPlace(link, snapshot)
                }
                // Not while either shell may still come up: the words are for the board's sheet or the assistant's box. Nor
                // before there is a sandbox to start an agent in: they wait while one is set up, as they do for a sign-in.
                asked?.takeIf { face != Face.UNKNOWN && snapshot.open != null }?.let { ask ->
                    asked = null
                    askedRaw = null
                    hand(ask)
                }
            }
            snapshot.session is SessionState.SignedOut -> {
                closeShell()
                closeAssistant()
                if (signIn == null) Shortcuts.forget(this)
                val shown = signIn ?: SignInView(this, browser, SignOut.lapsed).also {
                    signIn = it
                    saved?.let(it::restore)
                    saved = null
                    show(it)
                }
                handoff?.let { (id, verifier) ->
                    handoff = null
                    shown.redeem(id, verifier)
                }
                if (stale) shown.expired()
                stale = false
            }
        }
    }

    private fun renderShell(snapshot: Snapshot) {
        closeAssistant()
        val shown = shell ?: Shell(this, this, ::openAgent, ::newAgent, ::signOut, { sheet() }, { draft -> sheet().write(draft) }).also {
            shell = it
            it.restore(saved)
            show(it)
            it.started(lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
        }
        shown.render(snapshot)
        // The New agent sheet as it was, once the board under it is drawn from the snapshot.
        saved?.getBundle(SHEET)?.let { sheet().restore(it) }
        saved = null
    }

    private fun renderAssistant(snapshot: Snapshot) {
        closeShell()
        val was = saved
        saved = null
        val shown = assistant ?: AssistantShell(this, this, ::signOut, was).also {
            assistant = it
            Ui(this).ground(this, R.color.chat_ground)
            show(it)
            it.front(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
        }
        shown.render(snapshot)
    }

    private fun closeShell() {
        shell?.let {
            it.started(false)
            it.detachWeb()
        }
        shell = null
        // The sheet was the last account's, or is a board's that is gone: its draft and files with it.
        sheet?.let(root::removeView)
        sheet = null
    }

    private fun closeAssistant() {
        val gone = assistant ?: return
        gone.close(done = true)
        assistant = null
        Ui(this).ground(this)
    }

    override fun onResume() {
        super.onResume()
        Looks.refresh(this, madeIn)
        shell?.resumed()
        sheet?.resumed()
        assistant?.front(true)
    }

    override fun onPause() {
        assistant?.front(false)
        super.onPause()
    }

    // --- The assistant-only shell's conversation (ConversationScreen.Host) ---------------------------------------------

    override fun rowsDrawn(count: Int) = reportFullyDrawn()

    // The app's root: there is nowhere behind it to go.
    override fun leave() = Unit

    // Words, files or a start by voice from a share, a shortcut or another screen: the New agent sheet's over the board,
    // the one conversation's where the assistant is all there is.
    private fun hand(ask: Ask) {
        assistant?.let { return it.take(ask) }
        // Shared to a conversation Android's share sheet offered: into its box, on its sandbox.
        ask.to?.let { to ->
            HandOver.leave(to.agent) { box -> box.take(ask) }
            return openLink(to, AppState.snapshot)
        }
        // Up in the board's first frame when the app opened for it; slid up over a board already shown.
        sheet().open(ask, animate = drawn)
        // A start for the sheet (a share, a shortcut) is in use once the frame with the sheet is up.
        if (!drawn) frame.post { reportFullyDrawn() }
    }

    // --- The shell's web tabs and places (WebScreen) ------------------------------------------------------------------

    override val activity: ComponentActivity get() = this

    override fun routed(path: String, title: String, canGoBack: Boolean) {
        shell?.routed(path, title, canGoBack)
    }

    override val barred: Boolean get() = shell?.barred == true

    override fun headed(title: String, own: Boolean) {
        shell?.headed(title, own)
    }

    override fun back() {
        shell?.pageBack()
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

    private fun show(view: View) = over.show(view)

    /**
     * `intentic://auth?handoff=…&state=…`: the browser's sign-in coming back; a web link to an agent; or the New agent
     * sheet, asked for by a share, a shortcut or another screen, opened once someone is signed in.
     */
    private fun arrived(intent: Intent?) {
        SandboxPin.target(intent)?.let { id ->
            sheet?.close()
            agentLink = null
            placeLink = null
            asked = null
            askedRaw = null
            pin = PinLaunch(id)
            render(AppState.snapshot)
            return
        }
        intent?.let { NewAgent.ask(it, this) }?.let { ask ->
            asked = ask
            askedRaw = intent.takeIf { ask.files.isNotEmpty() || it.action == Intent.ACTION_SEND || it.action == Intent.ACTION_SEND_MULTIPLE }
            render(AppState.snapshot)
            return
        }
        // A call's Answer: it rings no more, and its page takes it.
        intent?.let(Ring::tagged)?.let { Ringing.stop(this, it) }
        intent?.let(PlaceLink::of)?.let {
            placeLink = it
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
            stale = true
            render(AppState.snapshot)
            return
        }
        handoff = id to verifier
        render(AppState.snapshot)
    }

    /** Defer drawing the previous sandbox until the pin resolves, even while the core sends the new board. */
    private fun resolvePin(launch: PinLaunch, snapshot: Snapshot): Boolean {
        when (launch.step(snapshot)) {
            PinLaunch.Step.WAIT -> return false
            PinLaunch.Step.SWITCH -> {
                Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = launch.id))) { outcome ->
                    if (outcome is Outcome.Failed && pin === launch && !isDestroyed) {
                        pin = null
                        render(AppState.snapshot)
                        pinFailed(R.string.ui_await_couldnt_load)
                    }
                }
                return false
            }
            PinLaunch.Step.UNAVAILABLE -> pinFailed(if (snapshot.unread) R.string.sandbox_diagnosis_platform_down_title else R.string.shell_mobile_menu_sandbox_unavailable)
            PinLaunch.Step.SHOW -> Unit
        }
        pin = null
        return true
    }

    private fun pinFailed(message: Int) {
        AlertDialog.Builder(this).setMessage(message).setPositiveButton(android.R.string.ok, null).create().showOverSandbox(this)
    }

    // The agent's conversation, natively, on the sandbox the link names (the core takes requests in order, so the
    // conversation opens on it); a page or the changes go over it on the shared WebView, Back returning to it. A web
    // address names the sandbox by its name and the tail of its id (web/SandboxSegment.kt), read back to its id here.
    private fun openLink(link: AgentLink, snapshot: Snapshot) {
        val sandbox = openNamed(link.sandbox, snapshot)
        // Assistant only there: this activity is that conversation, so moving to the sandbox is all there is to open. A
        // page the assistant made goes over it.
        val only = Snapshot.assistantOf(snapshot.sandboxes.firstOrNull { it.id == sandbox })
        if (only != null) {
            if (link.page != null && link.agent == only.conversation) {
                WebActivity.open(this, WebActivity.onSandbox("/agents/${Uri.encode(link.agent)}/pages/${Uri.encode(link.page)}", sandbox))
            }
            return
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

    // The sandbox a link names, by its name or its id, opened when it is not the open one; the open one when it names none.
    private fun openNamed(named: String?, snapshot: Snapshot): String? {
        val sandbox = named?.let { sandboxOfSegment(it, snapshot.sandboxes)?.id ?: it } ?: snapshot.open
        if (sandbox != null && sandbox != snapshot.open) {
            Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = sandbox)))
        }
        return sandbox
    }

    // A page of a sandbox over its board, Back returning to it; the board itself when no page is named. For somebody who
    // has their assistant only, moving to the sandbox is all there is to open.
    private fun openPlace(link: PlaceLink, snapshot: Snapshot) {
        val sandbox = openNamed(link.sandbox, snapshot)
        if (Snapshot.assistantOf(snapshot.sandboxes.firstOrNull { it.id == sandbox }) != null) return
        shell?.home()
        link.path?.let { WebActivity.open(this, WebActivity.onSandbox(it, sandbox)) }
    }

    // The one place a card opens: its conversation, native.
    private fun openAgent(card: BoardCard) = startActivity(ConversationActivity.intent(this, card.id))

    // The dock's line: the sheet grows out of it (redesign area 6), and listens at once when its mic was pressed.
    private fun newAgent(dictate: Boolean) = sheet().open(Ask(dictate = dictate))

    // --- Redesign area 6: the New agent sheet (NewAgentSheet.Host) ----------------------------------------------------

    // Built by the shell's idle pieces once the board's first frame is up, or at once when asked for before that.
    private fun sheet(): NewAgentSheet =
        sheet ?: NewAgentSheet(this, this).also {
            sheet = it
            root.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }

    override fun sheetShown(up: Boolean) {
        shell?.sheetShown(up)
        // TalkBack stays on the sheet: what it covers is not there to be read.
        frame.importantForAccessibility = if (up) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        // Up: the board stops shrinking for the keyboard (asked again only if it had already shrunk for it).
        if (!up || frame.paddingBottom != 0) frame.requestApplyInsets()
    }

    override fun reveal(agent: String) {
        shell?.reveal(agent)
    }

    override fun say(text: String) {
        shell?.say(text)
    }

    override fun revealDrafts() {
        shell?.revealDrafts()
    }

    override fun cardTop(): Int? = shell?.cardTop()

    override fun draftsTop(): Int? = shell?.draftsTop()

    override fun seed(): Seed? = shell?.seed()

    override fun drafted(words: String) {
        shell?.drafted(words)
    }

    override fun goBack() {
        moveTaskToBack(true)
    }

    private fun signOut() = SignOut.ask(this)

    private companion object {
        const val TAG = "MainActivity"
        const val HOLD_MS = 2_000L
        const val ASKED = "newAgent.asked"
        const val PIN = "sandbox.pin"
        const val SHEET = "newAgent.sheet"
    }
}

/** A shortcut can bring the same activity back with another sandbox. Its old menus and prompts must go too. */
internal fun Dialog.showOverSandbox(activity: Activity) {
    if (isShowing) return
    show()
    if (activity !is MainActivity) return
    window?.decorView?.doOnAttach { decor ->
        val listener = Consumer<Intent> { if (SandboxPin.target(it) != null) cancel() }
        activity.addOnNewIntentListener(listener)
        decor.doOnDetach { activity.removeOnNewIntentListener(listener) }
    }
}
