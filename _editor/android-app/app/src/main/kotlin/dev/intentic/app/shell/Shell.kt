package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.BoardView
import dev.intentic.app.board.NightSheet
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.NightHours
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.RequestWatchSandboxesInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebHost
import dev.intentic.app.web.WebScreen

/**
 * The signed-in app (redesign area 3): the root screens over the bottom bar, in the one activity. Agents is the board;
 * Workspace, Messages and Run are the one warm WebView ([WebHost]) kept here, a tab's press a visibility swap and a
 * route change inside the page (no activity, no reload, the board's list alive under it); More is native. A web place
 * opened from More or a sheet (Terminal, Settings, Add sandbox) shows in the same WebView with the page's title over it
 * and no bar; its Back steps back through the page, then returns to the tab it came from. Back on a tab steps back
 * through its page, then returns to Agents; on Agents it is the system's, which leaves the app. Leaving a tab or a place
 * is shown as the predictive back gesture runs.
 */
@SuppressLint("ViewConstructor")
class Shell(
    private val activity: ComponentActivity,
    private val screen: WebScreen,
    openAgent: (BoardCard) -> Unit,
    newAgent: () -> Unit,
    signOut: () -> Unit,
    // Redesign area 6: the New agent sheet, built as the first of the pieces made once the board is up.
    private val prepareNewAgent: () -> Unit = {},
) : LinearLayout(activity) {
    private val ui = Ui(activity)
    private var snapshot = Snapshot()
    // Each a Dialog with its own window: made after the first frame (in [prepare]), not before it.
    private val sandboxSheet by lazy(LazyThreadSafetyMode.NONE) { SandboxSheet(activity, ::switchTo, ::openPlace) }
    // The account's places, drawn by its sheet and by More alike (redesign area 3b).
    private val places by lazy(LazyThreadSafetyMode.NONE) { AccountPlaces(activity, ::openPlace) }
    private val accountSheet by lazy(LazyThreadSafetyMode.NONE) { AccountSheet(activity, places, signOut) }
    private var nightSheet: NightSheet? = null
    private val board = BoardView(activity, openAgent, newAgent, ::showSandboxes, ::showAccount, ::showNight)
    private var more: MoreView? = null
    private val bar = BottomBar(ui, ::select)

    // The web pane: the place's bar (its Back and the page's title, on a place only) over the WebView's holder.
    private val placeTitle = ui.barTitle("")
    private val placeBar = ui.row(
        ui.iconButton(R.drawable.ic_back, activity.getString(R.string.ui_action_back)) { back.handleOnBackPressed() },
        placeTitle.apply { layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(4) } },
    ).apply {
        setPadding(ui.dp(4), ui.dp(4), ui.dp(16), ui.dp(4))
        visibility = GONE
    }
    private val webHolder = FrameLayout(activity)
    private val webPane = ui.column(placeBar).apply {
        addView(webHolder, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        visibility = INVISIBLE
    }
    private var bars = androidx.core.graphics.Insets.NONE
    private val stage = FrameLayout(activity).apply {
        addView(board, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        addView(webPane, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    /** The root screen picked on the bar. */
    var tab = Tab.AGENTS
        private set

    /** A web place over [tab], from More or a sheet; null on the tab itself. */
    private var place: Place? = null
    private val routes = HashMap<Tab, String>()
    private var routesOf: String? = null
    private var webRoute: String? = null
    private var awaiting: String? = null
    private var canGoBack = false
    private var started = false
    private var watching = false
    private var restored: Bundle? = null
    private var preparing = false
    // Redesign area 6: while the New agent sheet is up the shared WebView is not made (its engine would stall the
    // typing); it is made once the sheet is down.
    private var sheetUp = false
    private var webOwed = false

    private val back: OnBackPressedCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            settle()
            val leave = { if (place != null) closePlace() else select(Tab.AGENTS) }
            if ((place != null || tab.web) && canGoBack) WebHost.back { stepped -> if (!stepped) leave() } else leave()
        }

        // The pane that is leaving follows the finger a little, and fades, while the gesture says it would leave.
        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (!leaving()) return
            val pane = if (place != null || tab.web) webPane else more ?: return
            val side = if (backEvent.swipeEdge == BackEventCompat.EDGE_RIGHT) -1 else 1
            pane.translationX = side * backEvent.progress * ui.px(PEEK)
            pane.alpha = 1f - backEvent.progress * FADE
        }

        override fun handleOnBackCancelled() = settle()
    }

    init {
        orientation = VERTICAL
        // The bar's soft edge falls above it, over the stage.
        clipChildren = false
        addView(stage, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        addView(bar, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        bar.picked(tab)
        // The web pane under the status bar; along the foot only on a place, where no bar takes the gesture area.
        ViewCompat.setOnApplyWindowInsetsListener(webPane) { _, insets ->
            bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            padWeb(insets.isVisible(WindowInsetsCompat.Type.ime()))
            insets
        }
    }

    /** Where the shell stood, put back after the activity was made again (a new look). */
    fun restore(state: Bundle?) {
        restored = state
    }

    fun save(state: Bundle) {
        state.putString(TAB, tab.name)
        for ((each, route) in routes) state.putString("$ROUTE${each.name}", route)
        routesOf?.let { state.putString(ROUTES_OF, it) }
        place?.let {
            state.putString(PLACE_PATH, it.path)
            state.putString(PLACE_TITLE, it.title)
        }
    }

    fun render(next: Snapshot) {
        snapshot = next
        if (next.open != routesOf) {
            // Another sandbox: every tab from its root, on it.
            routes.clear()
            routesOf = next.open
            if (place == null && tab.web) showWeb(root(tab))
        }
        val tabs = tabsFor(next)
        bar.shown(tabs)
        bar.counts(next.barCounts)
        board.render(next)
        more?.render(next)
        nightSheet?.refresh(next.barCounts?.night)
        restored?.let { state ->
            restored = null
            put(state, tabs)
        }
        if (tab !in tabs) select(Tab.AGENTS)
        watch()
    }

    /** The activity came into sight, or left it: the watch of other sandboxes runs only while the board shows. */
    fun started(on: Boolean) {
        started = on
        watch()
    }

    /** Back from a screen over the shell: the WebView may have moved there, and comes back to the route shown here. */
    fun resumed() {
        if (place == null && !tab.web) return
        if (WebHost.screen === screen && webHolder.childCount > 0) return
        webRoute = null
        showWeb(place?.path ?: routes[tab] ?: root(tab))
    }

    fun routed(path: String, title: String, canGoBack: Boolean) {
        webRoute = path
        this.canGoBack = canGoBack
        // The first route said after one was asked for, in another section, is the page finishing the last one (a tab
        // pressed while the last still loaded), or a redirect: not kept as the new tab's either way.
        val asked = awaiting
        awaiting = null
        if (asked != null && section(asked) != section(path)) return
        when {
            place != null -> if (title.isNotEmpty()) placeTitle.text = title
            tab.web -> routes[tab] = path
        }
    }

    /** The page's renderer died, and the WebView with it: Agents, until a web tab is pressed and makes another. */
    fun pageGone() {
        webHolder.removeAllViews()
        webRoute = null
        awaiting = null
        if (place != null) closePlace(Tab.AGENTS) else select(Tab.AGENTS)
    }

    /** The page handed over the app's home: the board, here. */
    fun home(): Boolean {
        if (place != null) closePlace(Tab.AGENTS) else select(Tab.AGENTS)
        return true
    }

    fun select(next: Tab) {
        if (place != null) {
            closePlace(next)
            return
        }
        if (next == tab) {
            // The picked tab again: a web tab goes back to its root, as the web's rail tile does.
            if (next.web) showWeb(root(next).also { routes.remove(next) })
            return
        }
        tab = next
        show()
    }

    /** A web screen of the open sandbox over the tab, with no bar: More's places, the sheets' Settings and Add. */
    fun openPlace(path: String, title: String) = showPlace(if (path.startsWith(HOME)) path else WebActivity.onSandbox(path, snapshot.open), title)

    private fun showPlace(full: String, title: String) {
        place = Place(full, title)
        placeTitle.text = title
        placeBar.visibility = VISIBLE
        bar.wanted = false
        canGoBack = false
        show()
        showWeb(full)
    }

    fun detachWeb() = WebHost.detach(screen)

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        // Added before the board's own (its archive and search), which is added as the board attaches and so goes first.
        activity.onBackPressedDispatcher.addCallback(back)
        if (preparing) return
        preparing = true
        // After the first frame is handed to the screen: work on the main thread while that frame is still being
        // reported would hold back the report, and with it the start the system measures.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) viewTreeObserver.registerFrameCommitCallback(::prepare) else prepare()
    }

    override fun onDetachedFromWindow() {
        back.remove()
        super.onDetachedFromWindow()
    }

    // The place shut, back on the tab it was opened over (or [then], pressed on the bar while it was up).
    private fun closePlace(then: Tab = tab) {
        place = null
        placeBar.visibility = GONE
        bar.wanted = true
        canGoBack = false
        tab = then
        show()
    }

    // Shows the tab picked (or the place over it): visibility alone, so the board's list stays laid out under the rest.
    private fun show() {
        val web = place != null || tab.web
        board.visibility = if (place == null && tab == Tab.AGENTS) VISIBLE else INVISIBLE
        webPane.visibility = if (web) VISIBLE else INVISIBLE
        // The page draws only while its pane shows (WebHost.shown); out of sight, a page left running asked for a frame
        // every vsync.
        if (!web && (WebHost.screen === screen || WebHost.screen == null)) WebHost.shown(false)
        val moreShown = place == null && tab == Tab.MORE
        if (moreShown) moreView().visibility = VISIBLE else more?.visibility = INVISIBLE
        if (place == null && tab.web) showWeb(routes[tab] ?: root(tab))
        bar.picked(tab)
        padWeb(false)
        back.isEnabled = place != null || tab != Tab.AGENTS
        watch()
    }

    // The WebView in this pane, moved to [path] unless it is already there.
    private fun showWeb(path: String) {
        if (WebHost.screen !== screen || webHolder.childCount == 0) {
            val page = WebHost.attach(screen)
            webHolder.addView(page, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            webRoute = null
        }
        WebHost.shown(true)
        if (path == webRoute) return
        awaiting = path
        WebHost.show(path)
    }

    // A route's first segment, its section: `/workspace/src?sandbox=…` is the workspace's.
    private fun section(path: String): String = path.substringBefore('?').substringBefore('#').trim('/').substringBefore('/')

    private fun root(tab: Tab): String = WebActivity.onSandbox(tab.path ?: "/workspace", snapshot.open)

    private fun moreView(): MoreView =
        more ?: MoreView(activity, ::openPlace, ::showAccount, places).also { view ->
            more = view
            view.visibility = INVISIBLE
            view.render(snapshot)
            stage.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }

    private fun padWeb(typing: Boolean) {
        val foot = if (place != null && !typing) bars.bottom else 0
        webPane.setPadding(bars.left, bars.top, bars.right, foot)
    }

    private fun leaving(): Boolean = !canGoBack || (place == null && !tab.web)

    private fun settle() {
        for (pane in listOfNotNull(webPane, more)) {
            pane.translationX = 0f
            pane.alpha = 1f
        }
    }

    private fun watch() {
        val on = started && place == null && tab == Tab.AGENTS && snapshot.session is SessionState.SignedIn
        if (on == watching) return
        watching = on
        Calls.send(Request.WatchSandboxes(RequestWatchSandboxesInner(on)))
    }

    /**
     * What a first press on the top bar or the tabs would otherwise build, made a piece at a time whenever the main
     * thread has nothing else to do: a press or a frame waits behind one piece at most, never the lot.
     */
    private fun prepare() {
        val pieces = ArrayDeque<() -> Unit>()
        // The New agent sheet first: the board's own press, and what a share or a shortcut opens.
        pieces.add(prepareNewAgent)
        pieces.add { sandboxSheet.prepare(snapshot.sandboxes, snapshot.open, snapshot.waiting) }
        pieces.add { accountSheet.prepare(email()) }
        pieces.add { nightSheet() }
        pieces.add { moreView() }
        // The shared WebView: making one loads the browser engine, a cost no start should wait for. Its page loads the
        // workspace, the web tab most opened.
        pieces.add { if (sheetUp) webOwed = true else warmWeb() }
        // An idle handler runs once per idle spell, so each piece posts the next: the message ends the spell.
        fun next() {
            post {
                Looper.myQueue().addIdleHandler {
                    pieces.removeFirst()()
                    if (pieces.isNotEmpty()) next()
                    false
                }
            }
        }
        next()
    }

    private fun warmWeb() = WebHost.warm(activity.applicationContext, root(Tab.WORKSPACE))

    // --- Redesign area 6: the New agent sheet over the shell -----------------------------------------------------------

    /** The New agent sheet came up or went: the board's button hides under it, and the WebView waits until it is down. */
    fun sheetShown(up: Boolean) {
        sheetUp = up
        board.newAgentShown(!up)
        if (!up && webOwed) {
            webOwed = false
            post { Looper.myQueue().addIdleHandler { warmWeb().let { false } } }
        }
    }

    /** The board, on Agents, with [agent]'s card in view: the conversation a New agent sheet just started. */
    fun reveal(agent: String) {
        if (place != null) closePlace(Tab.AGENTS) else select(Tab.AGENTS)
        board.reveal(agent)
    }

    fun say(text: String) = board.say(text, null)

    /** Where the board's Active lane begins on the screen, for the sheet to close into. */
    fun cardTop(): Int? = board.activeTop()

    private fun put(state: Bundle, tabs: Set<Tab>) {
        if (state.getString(ROUTES_OF) == snapshot.open) {
            for (each in Tab.entries) state.getString("$ROUTE${each.name}")?.let { routes[each] = it }
        }
        val saved = state.getString(TAB)?.let { name -> Tab.entries.firstOrNull { it.name == name } }
        if (saved != null && saved in tabs && saved != tab) select(saved)
        state.getString(PLACE_PATH)?.let { showPlace(it, state.getString(PLACE_TITLE).orEmpty()) }
    }

    private fun showSandboxes() = sandboxSheet.show(snapshot.sandboxes, snapshot.open, snapshot.waiting)

    private fun showAccount() = accountSheet.show(email())

    // The moon's sheet (redesign area 3b): made after the first frame, as the others are.
    private fun nightSheet(): NightSheet = nightSheet ?: NightSheet(activity, ::openPlace).also {
        nightSheet = it
        it.prepare()
    }

    private fun showNight(hours: NightHours) = nightSheet().show(hours)

    private fun email(): String? = (snapshot.session as? SessionState.SignedIn)?.content?.email

    private fun switchTo(sandbox: SandboxRow) = Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = sandbox.id)))

    private data class Place(val path: String, val title: String)

    companion object {
        private const val TAB = "shell.tab"
        private const val ROUTE = "shell.route."
        private const val ROUTES_OF = "shell.routesOf"
        private const val PLACE_PATH = "shell.place"
        private const val PLACE_TITLE = "shell.placeTitle"
        // Home, the account's, names no sandbox (its Add sandbox dialog, a setup to finish).
        private const val HOME = "/home"
        private const val PEEK = 24f
        private const val FADE = 0.2f
    }
}
