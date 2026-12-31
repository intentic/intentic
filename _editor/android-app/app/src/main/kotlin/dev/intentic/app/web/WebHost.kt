package dev.intentic.app.web

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.board.PageBoards
import dev.intentic.app.call.OnCall
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeWebSessionInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestWebSessionInner
import dev.intentic.app.core.WebDaemonSession
import dev.intentic.app.shell.PageShells
import dev.intentic.app.shell.Sections
import dev.intentic.app.ui.Looks
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The one WebView every screen the app does not draw shares (`_editor/web`, `app/environments/nativeApp.ts`). It is made
 * once, after the board's first frame, and moved into whichever [WebScreen] shows it (the shell's web tabs and places,
 * or a [WebActivity] over a conversation); its page is loaded once and
 * then moved between routes with `intenticEmbed.open` (`router/nativeHandoff.ts`), so a second web screen opens without
 * a reload.
 *
 * The page signs in with what the core holds: the platform cookie, set before the first load, and a daemon session per
 * sandbox, handed over with `intenticEmbed.adoptSession` before a route on a sandbox it has not signed into (a Google
 * account would otherwise meet a Google sign-in the WebView cannot show).
 */
@SuppressLint("StaticFieldLeak") // Holds the application context between screens, never an activity.
object WebHost {
    private const val TAG = "WebHost"
    private val main = Handler(Looper.getMainLooper())
    private var view: WebView? = null
    private var wrapper: MutableContextWrapper? = null

    // What a screen adds: the WebView under a cover in the canvas of the look ([WebCover]). While no screen shows the page
    // it keeps the last frame it drew, so a screen that sent it elsewhere showed that frame (Browsers, pressing
    // Capabilities next) until the page had routed and drawn again. The cover is up from the ask to that drawing: plain
    // for a moment, then saying it loads, and what is wrong once a load failed. Before it said so, a first load on a slow
    // network was an empty screen for as long as it took, and a failed one Chromium's own page, black on black.
    private var frame: FrameLayout? = null
    private var cover: WebCover? = null
    private var veil: Veil? = null
    private var covering: String? = null
    private val spin = Runnable { if (veil == Veil.PLAIN) wear(Veil.LOADING) }
    private val late = Runnable { if (veil == Veil.LOADING) wear(Veil.SLOW) }
    // A page that said its drawing follows, and has not drawn, has nothing under the cover to show.
    private val uncoverLate = Runnable { if (later) wear(Veil.SLOW) else uncover() }

    // The route the page last said it drew, whichever screen showed it, and the one it was last asked for.
    private var drawn: String? = null
    private var asked: String? = null

    // From an ask to the route it lands on, what the page says of its head is still the last page's.
    private val move = Move()

    // The screen the last route led to is not drawn yet, and the page will say when it is.
    private var later = false

    // What the last load ended in, until the page is up again; the loads tried since by themselves, and how many times in
    // a row the page died under a reader.
    private var failure: Veil? = null
    private var tries = 0
    private var pressed = false
    private var loads = 0
    private var deaths = 0
    private var diedAt = 0L
    private val again = Runnable { tryAgain() }
    private var network: ConnectivityManager.NetworkCallback? = null

    // The app's context in the app's theme, the page's context while no screen shows it. The WebView tells the page the
    // light it is in (`prefers-color-scheme`) from its context's theme (`isLightTheme`), and the application context
    // alone wears Android's default theme, which is light by night too: under the System look, a dark phone's web tabs
    // opened light.
    private var themed: Context? = null
    private var loaded = false
    private var ready = false
    private var loadedAt = 0L
    private val whenReady = ArrayList<() -> Unit>()
    private val adopted = HashSet<String>()

    /** Where the web editor is. A preview build points it at a local demo. */
    var base: String = BuildConfig.WEB_URL

    /** A preview build's demo page signs itself in: no session is asked of the core. */
    var sessionless = false

    /** Set by a preview build, to see every message the page posts. */
    var heard: ((String) -> Unit)? = null

    /** The screen showing the page, which hears its title and answers its file chooser. */
    var screen: WebScreen? = null
        private set

    private val origin: String get() = Uri.parse(base).let { "${it.scheme}://${it.authority}" }

    // What the page fills the screen with, while it does.
    private var full: FullScreen? = null

    // Whether a screen shows the page now. While none does, the WebView is paused: a page nobody sees went on drawing,
    // its animations asking the main thread for a frame every vsync (60 a second over a board at rest)
    // and its renderer drawing frames the hidden pane threw away. Paused, it still loads and runs its scripts.
    private var showing = false

    // Whether the page is in a call, which goes on with no screen showing it: it is not paused then. Its sound goes both
    // ways out of sight; its camera the engine itself holds still until the page is looked at again (WebView 91 and 133,
    // measured 2026-12-27).
    private var calling = false

    /** A screen showed the page, or stopped showing it: the WebView draws only while one does. */
    fun shown(on: Boolean) {
        val page = view ?: return
        if (on == showing) return
        showing = on
        lookers.toList().forEach { it() }
        if (!calling) if (on) page.onResume() else page.onPause()
        // A load that failed out of sight is tried again as someone looks.
        if (on && failure != null) main.post(again) else if (!on) main.removeCallbacks(again)
    }

    /** Whether a screen shows the page now, and what hears of that changing until the answer is called. */
    internal val isShown: Boolean get() = showing
    private val lookers = LinkedHashSet<() -> Unit>()

    internal fun observeShown(changed: () -> Unit): () -> Unit {
        lookers.add(changed)
        return { lookers.remove(changed) }
    }

    /** The page is in a call, or no longer ([OnCall]); a video one keeps the phone lit while it is looked at. */
    internal fun calling(on: Boolean, video: Boolean) {
        val page = view
        page?.keepScreenOn = on && video
        if (on == calling) return
        calling = on
        if (!showing) if (on) page?.onResume() else page?.onPause()
    }

    /** Hang up, pressed outside the page. Answers whether a call there heard it (`nativeCall.ts` `onNativeHangUp`). */
    internal fun hangUp(answer: (Boolean) -> Unit) =
        run("!!window.intenticEmbed && !!window.intenticEmbed.hangUp && window.intenticEmbed.hangUp()") { answer(it == "true") }

    /** Runs a press on one of the board's cards the page told of ([PageBoards]); [answered] once it has begun, or was refused. */
    internal fun pressCard(card: String, press: String, row: String?, answered: () -> Unit) {
        val named = listOfNotNull(card, press, row).joinToString(", ", transform = ::quoted)
        run("!!window.intenticEmbed && !!window.intenticEmbed.pressCard && window.intenticEmbed.pressCard($named)") { answered() }
    }

    /** The board came into sight: its cards told again as of now, their times having stood still while the phone slept. */
    internal fun tellCards() {
        if (ready) run("window.intenticEmbed && window.intenticEmbed.tellCards && window.intenticEmbed.tellCards()") {}
    }

    /** Debug builds: what a preview answers for the page it has none of, by the call and what it is about. */
    internal var standIn: ((call: String, about: String) -> String?)? = null

    /** What [agent]'s menu holds that the app draws none of itself (`nativeMenu.ts`); null where no page is up to say. */
    internal fun menuOf(agent: String, answer: (String?) -> Unit) =
        standIn?.let { answer(it("menu", agent)) } ?: if (ready) run("window.intenticEmbed && window.intenticEmbed.menu ? window.intenticEmbed.menu(${quoted(agent)}) : []", answer) else answer(null)

    /** Asks the page for the earlier chats that hold [query]; the answer comes as the message it tells the board by. */
    internal fun search(query: String, matchCase: Boolean) {
        standIn?.let { it("search", query) }
        if (ready) run("window.intenticEmbed && window.intenticEmbed.search && window.intenticEmbed.search(${quoted(query)}, $matchCase)") {}
    }

    /** Runs a press on what the page told of its own frame ([dev.intentic.app.shell.PageShells]). */
    internal fun pressShell(id: String) {
        if (ready) run("window.intenticEmbed && window.intenticEmbed.pressShell && window.intenticEmbed.pressShell(${quoted(id)})") {}
    }

    /** The app's frame came into sight, or something it says moved: the page asks again what it stops asking out of sight. */
    internal fun tellShell() {
        if (ready) run("window.intenticEmbed && window.intenticEmbed.tellShell && window.intenticEmbed.tellShell()") {}
    }

    /** The page loaded afresh where it is, whatever it was doing. */
    internal fun again() {
        load(drawn ?: asked ?: return)
    }

    /** The route the page is on, or on its way to; null while it has none. */
    internal val at: String? get() = drawn ?: asked

    /** The app's own context, once there is a page. */
    internal val app: Context? get() = themed?.applicationContext

    /**
     * Makes the WebView ahead of the first web screen and, when someone is signed in, loads the page into it, in the look
     * [context] wears (an activity's, over the phone's).
     */
    fun warm(context: Context, path: String) {
        if (view != null) return
        view = make(context.applicationContext).also { light(it, context) }
        load(path)
    }

    /** The page for [screen] to add to its layout: the WebView in its frame, moved out of the screen that had it. */
    fun attach(screen: WebScreen): View {
        val activity = screen.activity
        val page = view ?: make(activity.applicationContext).also { view = it }
        wrapper?.baseContext = activity
        light(page, activity)
        val holder = frame!!
        (holder.parent as? ViewGroup)?.removeView(holder)
        cover?.let(holder::removeView)
        cover = WebCover(activity, ::pressAgain).also {
            it.wear(veil)
            holder.addView(it, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }
        this.screen = screen
        return holder
    }

    fun detach(screen: WebScreen) {
        if (this.screen !== screen) return
        full?.leave()
        unfill()
        shown(false)
        (frame?.parent as? ViewGroup)?.removeView(frame)
        // Made in the screen's own look, and gone with it.
        cover?.let { frame?.removeView(it) }
        cover = null
        wrapper?.baseContext = themed ?: screen.activity.applicationContext
        this.screen = null
    }

    // The page's ground and light are the activity's, which wears the app's look over the phone's: what shows before the
    // page's first paint is the canvas of the look, and a WebView older than Android 13's rules (`isLightTheme`, 105 and
    // later) is told the light by force dark instead, darkening nothing but what the page's own dark styles say.
    @Suppress("DEPRECATION")
    private fun light(page: WebView, activity: Context) {
        page.setBackgroundColor(activity.getColor(R.color.canvas))
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) return
        val night = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        WebSettingsCompat.setForceDark(page.settings, if (night) WebSettingsCompat.FORCE_DARK_ON else WebSettingsCompat.FORCE_DARK_OFF)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK_STRATEGY)) {
            WebSettingsCompat.setForceDarkStrategy(page.settings, WebSettingsCompat.DARK_STRATEGY_WEB_THEME_DARKENING_ONLY)
        }
    }

    /** Shows [path]: the first load, or a move inside the page once it is up. */
    fun show(path: String) {
        if (!loaded || failure != null || stalled(ready, SystemClock.elapsedRealtime() - loadedAt)) return load(path)
        asked = path
        move.asked()
        later = false
        coverFor(path)
        whenUp {
            // Another was asked for while this one waited for the page, or for its sandbox's session.
            if (asked != path) return@whenUp
            bar()
            adopt(sandboxOf(path)) {
                if (asked != path) return@adopt
                move.begun()
                // False for a screen the app draws (or a path the page refuses): the app shows it itself, as it would
                // had the page handed it over.
                run("window.intenticEmbed.open(${quoted(path)})") { answer ->
                    if (answer != "true") {
                        move.over()
                        uncover()
                        Bridge.open(path)
                    }
                }
            }
        }
    }

    /** Tells the page whether the screen showing it draws a bar over it, which its head then does not repeat. */
    fun bar() = run("window.intenticEmbed && window.intenticEmbed.setBar && window.intenticEmbed.setBar(${screen?.barred == true})") {}

    /**
     * The page said it routed to [path]: once that route is drawn, the cover asked for it comes down. A route lands before
     * the shell or the view it leads to has come, and says that word of the drawing follows ([later]): then the cover waits
     * for [painted]. Answers whether this is the route the app sent the page to.
     */
    internal fun routed(path: String, later: Boolean): Boolean {
        drawn = path
        val landed = move.landed()
        // Said before the page was asked, it is the page finishing the last one.
        if (!move.hasBegun) return false
        this.later = later
        if (!later) covering?.let { drawnUnder(it, path) }
        return landed
    }

    private fun drawnUnder(asked: String, path: String) {
        if (place(asked) != place(path)) {
            // A redirect, once the page has had a moment to say another.
            main.removeCallbacks(uncoverLate)
            main.postDelayed(uncoverLate, REDIRECT_MS)
        } else {
            reveal(asked)
        }
    }

    /** What the last route led to is drawn. */
    internal fun painted() {
        if (!later) return
        later = false
        covering?.let(::reveal)
    }

    // The cover asked for [path] comes down with the frame the page has drawn under it.
    private fun reveal(path: String) {
        val page = view ?: return uncover()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
            WebViewCompat.postVisualStateCallback(page, 0L) { if (covering == path) uncover() }
        } else {
            page.postOnAnimation { page.postOnAnimation { if (covering == path) uncover() } }
        }
    }

    /** The page's head, for the bar of the screen showing it. */
    internal fun headed(title: String, own: Boolean) {
        if (!move.under) screen?.headed(title, own)
    }

    /**
     * Pastes into the page's focused field as a keyboard's own keys do (Shift+Insert), so the page hears a `paste` with
     * the clipboard's words in it. Only while the reader has the page on screen.
     */
    internal fun paste() {
        val page = view?.takeIf { showing && it.isAttachedToWindow } ?: return
        page.requestFocus()
        val now = SystemClock.uptimeMillis()
        for (action in intArrayOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            page.dispatchKeyEvent(KeyEvent(now, now, action, KeyEvent.KEYCODE_INSERT, 0, KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON))
        }
    }

    // Up while the page moves to another place than the one it last drew; a route in the same place (a step inside
    // Settings) moves under the reader's eyes as it does on the web. Up for [COVER_MS] at most over a page with
    // something drawn: a route it never reports (a redirect elsewhere) shows whatever it drew.
    private fun coverFor(path: String) {
        if (ready && veil == null && place(path) == drawn?.let(::place)) return
        covering = path
        settleTimers()
        // One still under way keeps the mark it already shows, and is not late for what was asked for only now.
        if (veil == null || veil?.failed == true) wear(Veil.PLAIN) else if (ready && veil == Veil.SLOW) wear(Veil.LOADING)
        main.postDelayed(spin, SPIN_MS)
        if (ready) main.postDelayed(uncoverLate, COVER_MS) else main.postDelayed(late, LATE_MS)
    }

    private fun uncover() {
        if (failure != null) return
        covering = null
        settleTimers()
        wear(null)
    }

    private fun settleTimers() = listOf(spin, late, uncoverLate).forEach(main::removeCallbacks)

    private fun wear(next: Veil?) {
        veil = next
        cover?.wear(next)
        // TalkBack reads what stands over the page, not the page behind it.
        view?.importantForAccessibility = if (next == null) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    private fun place(path: String): String = "${sectionOf(path)} ${sandboxOf(path).orEmpty()}"

    // A route's place is its section and the sandbox it is of (`/capabilities?sandbox=a` is not `/capabilities?sandbox=b`):
    // its first segment, and for a view's page the view as well, as each is a place of its own (`/ext/inbox`, `/ext/problems`).
    internal fun sectionOf(path: String): String {
        val parts = path.substringBefore('?').substringBefore('#').trim('/').split('/')
        return parts.take(if (parts.first() == "ext") 2 else 1).joinToString("/")
    }

    /**
     * The page fills the screen with [view], which lies along the phone's long side where the page says its picture does
     * (`data-wide`, `_extensions/viewers/src/media/fullScreen.ts`).
     */
    internal fun fill(view: View, callback: WebChromeClient.CustomViewCallback) {
        unfill()
        val activity = screen?.activity ?: return callback.onCustomViewHidden()
        val shown = FullScreen(activity, view, callback).also { full = it }
        run("document.querySelector('[data-wide=true]') !== null") { wide -> shown.turn(wide == "true") }
    }

    internal fun unfill() {
        full?.close()
        full = null
    }

    /** One step back inside the page; false when there is none, and the screen showing it should close. */
    fun back(answer: (Boolean) -> Unit) {
        if (!ready) return answer(false)
        run("window.intenticEmbed ? window.intenticEmbed.back() : false") { answer(it == "true") }
    }

    /** Signed out: the page must not keep the last person, in its cookies or its storage. */
    fun forget() {
        OnCall.over()
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
        view?.apply {
            clearHistory()
            loadUrl("about:blank")
        }
        loaded = false
        ready = false
        whenReady.clear()
        adopted.clear()
        drawn = null
        asked = null
        Sections.forget()
        PageBoards.forget()
        PageShells.forget()
        recovered()
        uncover()
    }

    // [quiet]: tried again by itself, under the words that say what is wrong, which stay until the page is up.
    private fun load(path: String, quiet: Boolean = false) {
        val page = view ?: return
        // What waited for a load that never came up asks for the screens before this one.
        whenReady.clear()
        adopted.clear()
        main.removeCallbacks(again)
        asked = path
        drawn = null
        loaded = true
        ready = false
        move.begun()
        later = false
        loadedAt = SystemClock.elapsedRealtime()
        loads += 1
        if (quiet) {
            covering = path
            // One that hangs is no better than one that failed.
            main.postDelayed(again, LOAD_MS)
        } else {
            if (deaths >= DEATHS && !pressed) return fail(Veil.BROKEN)
            failure = null
            coverFor(path)
            screen?.headed("", false)
        }
        session(null) {
            val joiner = if ('?' in path) '&' else '?'
            // `phone=pair`: this app pairs the phone itself (device/IntenticPhone.kt), so a phone card's Connect offers that
            // rather than another app to install; the link it opens comes back to WebClient.
            // `newagent=sheet`: this app opens its New agent sheet on the words a page hands it (PageMessage.Ask).
            // `back=app`: this app answers the page's own way back where the page has none left, and wears its head's name
            // on the bar it draws over it; `bar=1` while it draws one. `paste=app`: it pastes for the page ([paste]).
            // `share=app`: it opens the phone's share sheet on a link the page hands it (PageMessage.Share). `settings=`: what
            // of the phone's it changes when a page asks (PhoneSettings.kt). `calls=app`: it keeps the page's calls going
            // and has a Hang up of its own for them (PageMessage.Call). `board=cards`: its board draws the cards that are no
            // agent's as the page tells them (PageMessage.Board). `shell=app`: its own frame says what the page
            // tells it of the page's (PageMessage.Shell), and it rings for an agent's alert itself.
            val barred = if (screen?.barred == true) "&bar=1" else ""
            page.loadUrl("${base.trimEnd('/')}$path${joiner}embed=native&look=${Looks.name}&phone=pair&newagent=sheet&back=app&paste=app&share=app&calls=app&board=cards&shell=app&settings=${PhoneSettings.offered()}$barred")
        }
    }

    // --- A load that failed -------------------------------------------------------------------------------------------

    /** The page's main frame did not load: no network, no answer ([offline] is asked of the phone), or the server's failure. */
    internal fun failed() = fail(if (offline()) Veil.OFFLINE else Veil.UNREACHABLE)

    private fun fail(why: Veil) {
        if (!loaded) return
        // A press must be seen to do something, even where the answer is the same at once.
        val seen = SystemClock.elapsedRealtime() - loadedAt
        if (pressed && seen < PRESS_MS) {
            val mine = loads
            main.postDelayed({ if (mine == loads && !ready) fail(why) }, PRESS_MS - seen)
            return
        }
        pressed = false
        ready = false
        failure = why
        whenReady.clear()
        settleTimers()
        wear(why)
        screen?.headed("", false)
        listen(why == Veil.OFFLINE)
        main.removeCallbacks(again)
        if (why != Veil.BROKEN) main.postDelayed(again, retryAfter(tries))
    }

    // Up again, or let go: nothing failed, and nothing is tried by itself.
    private fun recovered() {
        failure = null
        tries = 0
        pressed = false
        listen(false)
        main.removeCallbacks(again)
    }

    // Try again, pressed on the cover.
    private fun pressAgain() {
        tries = 0
        deaths = 0
        pressed = true
        load(drawn ?: asked ?: return)
        wear(Veil.LOADING)
    }

    // By itself while someone looks at it, less and less often, and at once when this phone is back online.
    private fun tryAgain() {
        val path = drawn ?: asked
        if (failure == null || failure == Veil.BROKEN || path == null || !showing) return
        tries += 1
        if (frame?.windowVisibility == View.VISIBLE) {
            load(path, quiet = true)
        } else {
            main.postDelayed(again, retryAfter(tries))
        }
    }

    private fun connectivity(): ConnectivityManager? = themed?.getSystemService(ConnectivityManager::class.java)

    private fun offline(): Boolean = connectivity().let { it != null && it.activeNetwork == null }

    private fun listen(on: Boolean) {
        val connections = connectivity() ?: return
        network?.let(connections::unregisterNetworkCallback)
        network = null
        if (!on) return
        network = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                main.removeCallbacks(again)
                main.post(again)
            }
        }.also { connections.registerDefaultNetworkCallback(it, main) }
    }

    // The core's sessions for the page: the platform cookie (set before any load reads it) and, for [sandbox] or the
    // open one, the daemon's, adopted once the page is up.
    private fun session(sandbox: String?, then: () -> Unit) {
        if (sessionless) return then()
        Calls.send(Request.WebSession(RequestWebSessionInner(sandbox))) { outcome ->
            val session = (outcome as? Outcome.WebSession)?.content
            if (session == null) {
                Log.w(TAG, "no web session: ${(outcome as? Outcome.Failed)?.content?.message}")
            } else {
                keep(session)
            }
            then()
        }
    }

    private fun keep(session: OutcomeWebSessionInner) {
        val cookies = CookieManager.getInstance()
        cookies.setCookie(session.apiUrl, "${session.cookie}; Secure; HttpOnly; SameSite=Lax; Path=/")
        cookies.flush()
        session.daemon?.let { daemon -> whenUp { hand(daemon) } }
    }

    // Before a route on a sandbox the page has not signed into, its daemon session from the core.
    private fun adopt(sandbox: String?, then: () -> Unit) {
        if (sandbox == null || sandbox in adopted || sessionless) return then()
        Calls.send(Request.WebSession(RequestWebSessionInner(sandbox))) { outcome ->
            (outcome as? Outcome.WebSession)?.content?.daemon?.let(::hand)
            then()
        }
    }

    private fun hand(daemon: WebDaemonSession) {
        val session = buildJsonObject {
            put("token", daemon.token)
            put("expiresAt", daemon.expiresAt.toLong())
            put("email", daemon.email)
        }
        run("window.intenticEmbed.adoptSession(${quoted(daemon.sandbox)}, $session)") { answer ->
            if (answer == "true") adopted.add(daemon.sandbox)
        }
    }

    /**
     * Whether a load begun [age] ms ago is given up on: the connection dropped under it, so its router never came up, and
     * every web screen stayed blank until the app was closed. The next one opened loads again, from the cache what arrived.
     */
    internal fun stalled(ready: Boolean, age: Long): Boolean = !ready && age > LOAD_MS

    private fun whenUp(work: () -> Unit) {
        if (ready) work() else whenReady.add(work)
    }

    /** How long after the [tries]th load that failed the next one starts by itself. */
    internal fun retryAfter(tries: Int): Long = RETRY_MS[tries.coerceAtMost(RETRY_MS.lastIndex)]

    /** Whether the page has its router up. */
    internal val isUp: Boolean get() = ready

    /** The page's first `routed`: its router, and `intenticEmbed` with it, is up. */
    internal fun up() {
        if (ready) return
        ready = true
        recovered()
        main.removeCallbacks(late)
        if (covering != null) main.postDelayed(uncoverLate, FIRST_MS)
        // The screen may have changed since the address said whether it draws a bar.
        bar()
    }

    /** That first route is heard by everyone: what was asked for while the page loaded goes ahead. */
    internal fun goOn() {
        val waiting = whenReady.toList()
        whenReady.clear()
        waiting.forEach { it() }
    }

    /** A main-frame load began: the page is not up until it routes. One the page began itself is covered as a first load is. */
    internal fun reloading() {
        val itself = ready
        ready = false
        loadedAt = SystemClock.elapsedRealtime()
        // Whatever call the page was in went with it.
        OnCall.over()
        if (!itself) return
        move.begun()
        (drawn ?: asked)?.let(::coverFor)
        screen?.headed("", false)
    }

    /** The renderer died: the WebView is let go, and the screen showing it asks for another. */
    internal fun gone() {
        OnCall.over()
        unfill()
        // Dying under a reader, again and again, is the page's own doing; out of sight it is the phone taking memory back.
        val now = SystemClock.elapsedRealtime()
        if (showing && frame?.windowVisibility == View.VISIBLE) {
            deaths = if (now - diedAt < DEATHS_MS) deaths + 1 else 1
            diedAt = now
        }
        view = null
        PageBoards.lost()
        (frame?.parent as? ViewGroup)?.removeView(frame)
        frame = null
        cover = null
        screen = null
        showing = false
        lookers.toList().forEach { it() }
        drawn = null
        asked = null
        loaded = false
        ready = false
        whenReady.clear()
        adopted.clear()
        recovered()
        uncover()
    }

    private fun run(script: String, answer: (String?) -> Unit) {
        view?.evaluateJavascript(script, answer) ?: answer(null)
    }

    private fun quoted(text: String): String = Json.encodeToString(JsonPrimitive.serializer(), JsonPrimitive(text))

    private fun sandboxOf(path: String): String? = Uri.parse(path).getQueryParameter("sandbox")

    @SuppressLint("SetJavaScriptEnabled")
    private fun make(app: Context): WebView {
        val theme = themed ?: ContextThemeWrapper(app, R.style.Theme_Intentic).also { themed = it }
        val wrap = MutableContextWrapper(theme)
        wrapper = wrap
        return WebView(wrap).also { page -> framed(page, theme) }.apply {
            with(settings) {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
                userAgentString = "$userAgentString IntenticApp/${BuildConfig.VERSION_NAME}"
                // Focus given to the view (as the app comes back to the front) stays where it is on the page. By default it goes to
                // the page's first link or button, which then stands ringed, or shows itself. (2026-12-26)
                setNeedInitialFocus(false)
                // Who is on a call is heard as it connects, answered from a notification too: no press on the page came first.
                mediaPlaybackRequiresUserGesture = false
            }
            // The page wears the app's look itself; the WebView must not darken it a second time.
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
            }
            // A payment or a card purchase the page approves may take the account's passkey, which is this app's too (its asset links).
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
                WebSettingsCompat.setWebAuthenticationSupport(settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
            }
            setBackgroundColor(theme.getColor(R.color.canvas))
            webViewClient = WebClient(origin)
            webChromeClient = WebChrome(origin)
            setDownloadListener(Downloads(this))
            // Made ahead of any screen that shows it: paused until one does ([shown]).
            onPause()
            showing = false
            // Injected only into frames of the web editor's own origin, unlike addJavascriptInterface, which every frame
            // would see, the sandbox's own apps under Browsers included.
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(this, "intenticNative", setOf(origin)) { _, message, _, mainFrame, _ ->
                    val data = message.data
                    if (mainFrame && data != null) main.post { Bridge.heard(data) }
                }
            } else {
                Log.w(TAG, "this WebView cannot take web messages: the page will run as a browser would")
            }
        }
    }

    // The frame is made in the app's own context, as it outlives every screen that shows it; its cover is each screen's.
    private fun framed(page: WebView, theme: Context) {
        val match = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
        frame = FrameLayout(theme).apply {
            addView(page, match)
            // Every screen that shows the page already keeps it clear of the system bars and the cutout. Told them as
            // well, the page kept clear of them a second time (`env(safe-area-inset-bottom)`, ShellMobile.vue): a band
            // the navigation bar's height, empty, along the foot of every place. The keyboard's insets still reach it.
            ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
                WindowInsetsCompat.Builder(insets)
                    .setInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
                    .setDisplayCutout(null)
                    .build()
            }
        }
    }

    // The cover: plain until a reader would wonder, then a mark that it loads; a load that is late says so; and how long a
    // page already up may take to say where it went.
    private const val SPIN_MS = 400L
    private const val LATE_MS = 10_000L
    private const val COVER_MS = 8_000L
    private const val REDIRECT_MS = 700L

    // Past the longest the page itself waits for its first screen (`firstScreenDrawn.ts`).
    private const val FIRST_MS = 10_000L

    // How long a press of Try again shows for, and when a failed load is tried by itself.
    private const val PRESS_MS = 700L
    private val RETRY_MS = longArrayOf(4_000, 10_000, 20_000, 40_000, 60_000)

    // The page dying this often within this long is not reloaded again until a press asks.
    private const val DEATHS = 2
    private const val DEATHS_MS = 60_000L

    // Past a slow phone's first load on a slow network. A press while one is late starts it again (the cover offers it), so
    // a tab pressed over it waits with it rather than throwing away what has arrived.
    private const val LOAD_MS = 45_000L
}
