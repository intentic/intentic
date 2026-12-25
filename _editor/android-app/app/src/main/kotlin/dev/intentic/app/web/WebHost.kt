package dev.intentic.app.web

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.content.res.Configuration
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.webkit.CookieManager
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
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeWebSessionInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestWebSessionInner
import dev.intentic.app.core.WebDaemonSession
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

    // What a screen adds: the WebView under a plain cover in the canvas of the look. While no screen shows the page it
    // keeps the last frame it drew, so a screen that sent it elsewhere showed that frame (Browsers, pressing
    // Capabilities next) until the page had routed and drawn again. The cover is up from the ask to that drawing.
    private var frame: FrameLayout? = null
    private var cover: View? = null
    private var covering: String? = null
    private var heardSince = 0
    private val uncoverLate = Runnable { uncover() }

    // The route the page last said it drew, whichever screen showed it.
    private var drawn: String? = null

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

    // Whether a screen shows the page now. While none does, the WebView is paused: a page nobody sees went on drawing,
    // its animations asking the main thread for a frame every vsync (60 a second over a board at rest)
    // and its renderer drawing frames the hidden pane threw away. Paused, it still loads and runs its scripts.
    private var showing = false

    /** A screen showed the page, or stopped showing it: the WebView draws only while one does. */
    fun shown(on: Boolean) {
        val page = view ?: return
        if (on == showing) return
        showing = on
        if (on) page.onResume() else page.onPause()
    }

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
        cover?.setBackgroundColor(activity.getColor(R.color.canvas))
        val holder = frame!!
        (holder.parent as? ViewGroup)?.removeView(holder)
        this.screen = screen
        return holder
    }

    fun detach(screen: WebScreen) {
        if (this.screen !== screen) return
        shown(false)
        (frame?.parent as? ViewGroup)?.removeView(frame)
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
        if (!loaded || stalled(ready, SystemClock.elapsedRealtime() - loadedAt)) {
            // What waited for the load that never came up asks for the screens before this one.
            whenReady.clear()
            adopted.clear()
            load(path)
            return
        }
        coverFor(path)
        whenUp {
            adopt(sandboxOf(path)) {
                // False for a screen the app draws (or a path the page refuses): the app shows it itself, as it would
                // had the page handed it over.
                run("window.intenticEmbed.open(${quoted(path)})") { answer ->
                    if (answer != "true") {
                        uncover()
                        Bridge.open(path)
                    }
                }
            }
        }
    }

    /** The page said it routed to [path]: once that route is drawn, the cover asked for it comes down. */
    internal fun routed(path: String) {
        drawn = path
        val asked = covering ?: return
        // The first route said in another place may be the page finishing the last one; a second is a redirect.
        if (place(asked) != place(path) && ++heardSince < 2) return
        val page = view ?: return uncover()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
            WebViewCompat.postVisualStateCallback(page, 0L) { if (covering == asked) uncover() }
        } else {
            page.postOnAnimation { page.postOnAnimation { if (covering == asked) uncover() } }
        }
    }

    // Up while the page moves to another place than the one it last drew; a route in the same place (a step inside
    // Settings) moves under the reader's eyes as it does on the web. Never up for longer than [COVER_MS]: a route
    // the page never reports (a redirect elsewhere) shows whatever it drew.
    private fun coverFor(path: String) {
        if (place(path) == drawn?.let(::place)) return uncover()
        covering = path
        heardSince = 0
        cover?.visibility = View.VISIBLE
        main.removeCallbacks(uncoverLate)
        main.postDelayed(uncoverLate, COVER_MS)
    }

    private fun uncover() {
        covering = null
        cover?.visibility = View.GONE
        main.removeCallbacks(uncoverLate)
    }

    // A route's place: its first segment and the sandbox it is of (`/capabilities?sandbox=a` is not `/capabilities?sandbox=b`).
    private fun place(path: String): String {
        val section = path.substringBefore('?').substringBefore('#').trim('/').substringBefore('/')
        return "$section ${sandboxOf(path).orEmpty()}"
    }

    /** One step back inside the page; false when there is none, and the screen showing it should close. */
    fun back(answer: (Boolean) -> Unit) {
        if (!ready) return answer(false)
        run("window.intenticEmbed ? window.intenticEmbed.back() : false") { answer(it == "true") }
    }

    /** Signed out: the page must not keep the last person, in its cookies or its storage. */
    fun forget() {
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
        uncover()
    }

    private fun load(path: String) {
        val page = view ?: return
        coverFor(path)
        loaded = true
        ready = false
        loadedAt = SystemClock.elapsedRealtime()
        session(null) {
            val joiner = if ('?' in path) '&' else '?'
            // `phone=pair`: this app pairs the phone itself (device/IntenticPhone.kt), so a phone card's Connect offers that
            // rather than another app to install; the link it opens comes back to WebClient.
            // `newagent=sheet`: this app opens its New agent sheet on the words a page hands it (PageMessage.Ask).
            page.loadUrl("${base.trimEnd('/')}$path${joiner}embed=native&look=${Looks.name}&phone=pair&newagent=sheet")
        }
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

    /** The page's first `routed`: its router, and `intenticEmbed` with it, is up. */
    internal fun up() {
        if (ready) return
        ready = true
        val waiting = whenReady.toList()
        whenReady.clear()
        waiting.forEach { it() }
    }

    /** A main-frame load began again (a reload): the page is not up until it routes. */
    internal fun reloading() {
        ready = false
        loadedAt = SystemClock.elapsedRealtime()
    }

    internal fun gone() {
        view = null
        (frame?.parent as? ViewGroup)?.removeView(frame)
        frame = null
        cover = null
        drawn = null
        uncover()
        loaded = false
        ready = false
        adopted.clear()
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
            }
            // The page wears the app's look itself; the WebView must not darken it a second time.
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
            }
            setBackgroundColor(theme.getColor(R.color.canvas))
            webViewClient = WebClient(origin)
            webChromeClient = WebChrome()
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

    // The frame and its cover are made in the app's own context, as they outlive every screen that shows them. The
    // cover takes the presses meant for the page it hides.
    private fun framed(page: WebView, theme: Context) {
        val match = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
        val sheet = View(theme).apply {
            setBackgroundColor(theme.getColor(R.color.canvas))
            isClickable = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            visibility = if (covering != null) View.VISIBLE else View.GONE
        }
        cover = sheet
        frame = FrameLayout(theme).apply {
            addView(page, match)
            addView(sheet, FrameLayout.LayoutParams(match))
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

    private const val COVER_MS = 1500L

    // Past a slow phone's first load on a slow network, short of a reader giving up on the app.
    private const val LOAD_MS = 20_000L
}
