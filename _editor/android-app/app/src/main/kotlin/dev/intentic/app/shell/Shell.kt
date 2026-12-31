package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.AwaySheet
import dev.intentic.app.board.BoardView
import dev.intentic.app.board.PageBoards
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.RequestWatchSandboxesInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.WhenAway
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebHost
import dev.intentic.app.web.WebScreen
import dev.intentic.app.web.sandboxNamed
import dev.intentic.app.web.sandboxOfSegment

/**
 * The signed-in app (redesign area 3): the root screens under the [Dock], in the one activity. Agents is the board;
 * Workspace, Contacts and Run are the one warm WebView ([WebHost]) kept here, a tab's press a visibility swap and a
 * route change inside the page (no activity, no reload, the board's list alive under it); More is native. A web place
 * opened from More or a sheet (Terminal, Account, Add sandbox) shows in the same WebView under a bar with its name, the
 * one name and way back on the screen (the page's head leaves both to it), the dock still under it with More picked,
 * where the app keeps every page that is no tab's own; its Back steps back through the page, then returns to the tab it
 * was opened over, and a tile's press goes to that tab. A path that is a tab's own (More's unread messages) opens in that tab. The screens run to the window's foot under the dock: a
 * native one scrolls under its glass and pads its end by what the dock keeps; a page stops above it. In a contact's
 * conversation the dock steps aside, as an agent's has none. Back on a tab steps
 * back through its page, to the tab's own first page, then returns to Agents (or to where the tab was opened from); on
 * Agents it folds the dock's tabs where they stand open over the line, else it is the system's, which leaves the app.
 * Leaving a tab or a place is shown as the predictive back gesture runs.
 */
@SuppressLint("ViewConstructor")
class Shell(
    private val activity: ComponentActivity,
    private val screen: WebScreen,
    openAgent: (BoardCard) -> Unit,
    // A new agent asked for in the dock's line, by voice when its mic was pressed.
    newAgent: (dictate: Boolean) -> Unit,
    private val signOut: () -> Unit,
    // Redesign area 6: the New agent sheet, built as the first of the pieces made once the board is up.
    private val prepareNewAgent: () -> Unit = {},
    /** Puts one of the board's drafts back in the New agent sheet. */
    writeOn: (draft: String) -> Unit = {},
) : FrameLayout(activity) {
    private val ui = Ui(activity)
    private var snapshot = Snapshot()
    // Each a Dialog with its own window: made after the first frame (in [prepare]), not before it.
    private val sandboxSheet by lazy(LazyThreadSafetyMode.NONE) { SandboxSheet(activity, ::switchTo, ::openPlace) }
    // The account's places, drawn by its sheet and by More alike (redesign area 3b).
    private val places by lazy(LazyThreadSafetyMode.NONE) { AccountPlaces(activity, ::openPlace, signOut) }
    private val accountSheet by lazy(LazyThreadSafetyMode.NONE) { AccountSheet(activity, places) }
    private var awaySheet: AwaySheet? = null
    private val board = BoardView(activity, openAgent, ::showSandboxes, ::showAccount, ::showAway) { writeOn(it.agent) }
    private var more: MoreView? = null
    // In the board's place while no sandbox is open.
    private var none: NoSandboxView? = null
    private val dock = Dock(ui, ::select, write = { newAgent(false) }, dictate = { newAgent(true) })
    private val canvasFoot = fade(ui.color(R.color.canvas))
    private val pictureFoot = if (Looks.dusk(activity)) fade(ui.color(R.color.dusk_low)) else canvasFoot
    // The scroll's edge (redesign of the foot): the screens fade into the canvas from the dock's top to the window's
    // foot, so a card meets the glass and the system's buttons softly. As tall as what the dock keeps; once it slides
    // away, only the system's bars stay faded. Over Sunset's picture they fade into the picture's own foot.
    private val foot = View(activity).apply {
        background = canvasFoot
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    // What the dock keeps of the window's foot: a page stops above it, a native screen pads its end by it.
    private var footprint = 0

    // The web pane: the place's bar (its Back and the page's title, on a place only) over the WebView's holder.
    private val placeTitle = ui.barTitle("")
    private val placeBar = ui.row(
        ui.iconButton(R.drawable.ic_back, activity.getString(R.string.ui_action_back)) { back.handleOnBackPressed() },
        placeTitle.apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(4) } },
    ).apply {
        setPadding(ui.dp(4), ui.dp(4), ui.dp(16), ui.dp(4))
        visibility = GONE
    }
    private val webHolder = FrameLayout(activity)
    private val webPane = ui.column(placeBar).apply {
        addView(webHolder, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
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
    // Where each web tab's page was left, and whose sandbox those routes are of.
    private val spots = HashMap<Tab, Spot>()
    private var routesOf: String? = null
    private var tabs = setOf(Tab.AGENTS, Tab.MORE)
    // The native tab a web one was opened from by a press on it, which Back returns to.
    private var from: Tab? = null
    // Whether the page was put back past its first page, so its own history starts there and not at the first.
    private var keptDeep = false
    // What the page calls itself, for a place's bar: its head's name, and its route's.
    private var head = ""
    private var routeTitle = ""
    private var webRoute: String? = null
    private var awaiting: String? = null
    private var canGoBack = false
    private var started = false
    private var watching = false
    private var ran: Boolean? = null
    private var restored: Bundle? = null
    private var preparing = false
    private var stopTold: List<() -> Unit> = emptyList()
    // Redesign area 6: while the New agent sheet is up the shared WebView is not made (its engine would stall the
    // typing); it is made once the sheet is down.
    private var sheetUp = false
    private var webOwed = false

    private val back: OnBackPressedCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            settle()
            // The tabs opened over the board's line are what is open there: folded again, and the board stays.
            if (dock.opened) return dock.fold()
            if ((place != null || tab.web) && canGoBack) WebHost.back { stepped -> if (!stepped) leave() } else leave()
        }

        // The pane that is leaving follows the finger a little, and fades, while the gesture says it would leave.
        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (dock.opened || !leaving()) return
            val pane = if (place != null || tab.web) webPane else more ?: return
            val side = if (backEvent.swipeEdge == BackEventCompat.EDGE_RIGHT) -1 else 1
            pane.translationX = side * backEvent.progress * ui.px(PEEK)
            pane.alpha = 1f - backEvent.progress * FADE
        }

        override fun handleOnBackCancelled() = settle()
    }

    init {
        // The dock's drop falls past its own bounds.
        clipChildren = false
        addView(stage, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(foot, LayoutParams(LayoutParams.MATCH_PARENT, 0, android.view.Gravity.BOTTOM))
        addView(dock, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, android.view.Gravity.BOTTOM))
        dock.backdrop = stage
        dock.placed = { kept, floor, away ->
            if (kept != footprint) {
                footprint = kept
                padWeb()
                more?.dock(kept)
                foot.layoutParams = foot.layoutParams.apply { height = kept }
            }
            foot.translationY = away * (kept - floor)
            board.dock(kept)
        }
        dock.turned = ::backOn
        board.scrolled = dock::passed
        board.asksChanged = ::asks
        dock.picked(tab, board = true)
        dock.frosted(true)
        // The web pane under the status bar and inside the sides; the dock under it takes the foot.
        ViewCompat.setOnApplyWindowInsetsListener(webPane) { _, insets ->
            bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            padWeb()
            insets
        }
    }

    /** Where the shell stood, put back after the activity was made again (a new look). */
    fun restore(state: Bundle?) {
        restored = state
    }

    fun save(state: Bundle) {
        state.putString(TAB, tab.name)
        for ((each, spot) in spots) {
            state.putString("$ROUTE${each.name}", spot.at)
            state.putBoolean("$DEEP${each.name}", spot.deep)
        }
        routesOf?.let { state.putString(ROUTES_OF, it) }
        place?.let {
            state.putString(PLACE_PATH, it.path)
            state.putString(PLACE_TITLE, it.title)
            state.putString(PLACE_AT, it.spot.at)
            state.putBoolean(PLACE_DEEP, it.spot.deep)
        }
    }

    fun render(next: Snapshot) {
        snapshot = next
        val empty = next.open == null
        dock.idle = empty
        if (empty) noneView().render(next)
        if (next.open != routesOf) {
            // Another sandbox: every tab from its root, on it.
            spots.clear()
            routesOf = next.open
            // The first one just made on Home, or another: it is what the place was for.
            if (place?.path?.startsWith(HOME) == true) closePlace(Tab.AGENTS)
            if (place == null && tab.web) showSpot(rootOf(tab))
            standHere()
        }
        tabs = tabsFor(next)
        dock.shown(tabs)
        dock.speaks(next.words)
        count()
        board.render(next)
        more?.render(next)
        awaySheet?.refresh(next.barCounts?.whenAway)
        restored?.let { state ->
            restored = null
            put(state, tabs)
        }
        if (tab !in tabs || empty && tab != Tab.AGENTS) select(Tab.AGENTS)
        shownBoard()
        watch()
    }

    private fun fade(into: Int) = android.graphics.drawable.GradientDrawable(
        android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
        FOOT_FADE.map { androidx.core.graphics.ColorUtils.setAlphaComponent(into, (it * 255).toInt()) }.toIntArray(),
    )

    // Agents' own screen: the board, or what stands in its place with no sandbox open.
    private fun shownBoard() {
        val here = place == null && tab == Tab.AGENTS
        val empty = snapshot.open == null
        board.visibility = if (here && !empty) VISIBLE else INVISIBLE
        none?.visibility = if (here && empty) VISIBLE else INVISIBLE
        val under = if (here) pictureFoot else canvasFoot
        if (foot.background !== under) foot.background = under
        asks()
    }

    // A new agent can be asked for from every screen the dock stands under, past what the board itself is busy with.
    private fun asks() = dock.asks(snapshot.open != null && SandboxSheet.drives(snapshot.openSandbox?.role) && (place != null || tab != Tab.AGENTS || board.asks))

    private fun backOn() {
        back.isEnabled = place != null || tab != Tab.AGENTS || dock.opened
    }

    private fun noneView(): NoSandboxView =
        none ?: NoSandboxView(activity, ::openPlace, ::showAccount).also {
            none = it
            stage.addView(it, 1, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }

    /** The activity came into sight, or left it: the watch of other sandboxes runs only while the board shows. */
    fun started(on: Boolean) {
        started = on
        if (on) WebHost.tellShell()
        watch()
    }

    /** Back from a screen over the shell: the WebView may have moved there, and comes back to the route shown here. */
    fun resumed() {
        if (place == null && !tab.web) return
        if (WebHost.screen === screen && webHolder.childCount > 0) return
        webRoute = null
        showSpot(place?.spot ?: spots[tab] ?: rootOf(tab))
    }

    /** Whether a bar of the shell's stands over the page: on a place, never on a tab. */
    val barred: Boolean get() = place != null

    fun routed(path: String, title: String, canGoBack: Boolean) {
        webRoute = path
        this.canGoBack = canGoBack
        stepAside()
        // The first route said after one was asked for, in another section, is the page finishing the last one (a tab
        // pressed while the last still loaded), or a redirect: not kept as the new tab's either way.
        val asked = awaiting
        awaiting = null
        if (asked != null && section(asked) != section(path)) return
        // Nor is a page of another sandbox, the last one's still landing after a switch: kept, the tab opened on it again.
        if (place == null && !ofSandbox(path, snapshot.open, snapshot.sandboxes)) return
        val spot = place?.spot ?: if (tab.web) spots.getOrPut(tab) { rootOf(tab) } else return
        spot.routed(path, canGoBack, keptDeep)
        routeTitle = title
        namePlace()
    }

    /** What the page's head goes by, for the place's bar, which goes for a page that draws a whole one itself. */
    fun headed(title: String, own: Boolean) {
        head = title
        placeBar.visibility = if (place != null && !own) VISIBLE else GONE
        namePlace()
    }

    /** A way back pressed on the page, at the page it was opened on. */
    fun pageBack() {
        if (place != null || tab.web) leave()
    }

    /** The page's renderer died, and the WebView with it: another is made here, or as the app is next looked at. */
    fun pageGone() {
        webHolder.removeAllViews()
        webRoute = null
        awaiting = null
        canGoBack = false
        stepAside()
        if (started) resumed()
    }

    /** A pinned icon opens the board even if the last visit ended in an archive, search or web tab. */
    internal fun fromShortcut() {
        dock.fold()
        if (place != null || tab != Tab.AGENTS) home()
        board.fromShortcut()
        dock.reveal()
    }

    /** The page handed over the app's home: the board, here. */
    fun home(): Boolean {
        if (place != null) closePlace(Tab.AGENTS) else select(Tab.AGENTS)
        return true
    }

    fun select(next: Tab) {
        from = null
        if (place != null) {
            closePlace(next)
            return
        }
        if (next == tab) {
            // The picked tab again: a web tab goes back to its root, as the web's rail tile does; a native one to its top.
            when (next) {
                Tab.AGENTS -> board.toTop()
                Tab.MORE -> more?.toTop()
                else -> {
                    spots.remove(next)
                    showSpot(rootOf(next))
                }
            }
            dock.reveal()
            return
        }
        tab = next
        show()
    }

    /** A web screen of the open sandbox, under [title]: over the tab, or in the tab whose own it is. */
    fun openPlace(path: String, title: String) {
        val full = if (path.startsWith(HOME)) path else WebActivity.onSandbox(path, snapshot.open)
        val own = tabFor(path, tabs) ?: return showPlace(Place(full, title))
        val here = tab
        place = null
        placeBar.visibility = GONE
        canGoBack = false
        spots[own] = Spot(full)
        tab = own
        show()
        from = here.takeIf { !it.web }
    }

    private fun showPlace(next: Place) {
        place = next
        head = ""
        routeTitle = ""
        placeBar.visibility = VISIBLE
        namePlace()
        canGoBack = false
        show()
        showSpot(next.spot)
    }

    private fun namePlace() {
        val over = place ?: return
        val name = placeName(over.title, over.spot.deep, head, routeTitle)
        if (placeTitle.text.toString() != name) placeTitle.text = name
    }

    // The page has no step back of its own: to the first page of the tab or the place, where it was put back past it;
    // then out of it, to where it was opened from.
    private fun leave() {
        val spot = place?.spot ?: spots[tab]?.takeIf { tab.web }
        val first = place?.path ?: if (tab.web) root(tab) else null
        val came = from
        when {
            spot != null && first != null && pastFirst(spot, first) -> {
                canGoBack = false
                spot.at = first
                spot.deep = false
                showSpot(spot)
            }
            place != null -> closePlace()
            came != null && tab.web -> select(came)
            else -> select(Tab.AGENTS)
        }
    }

    fun detachWeb() = WebHost.detach(screen)

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        // Added before the board's own (its archive and search), which is added as the board attaches and so goes first.
        activity.onBackPressedDispatcher.addCallback(back)
        stopTold = listOf(PageBoards.observe(::told), Sections.observe(::count), PageShells.observe(::toldShell))
        told()
        if (preparing) return
        preparing = true
        // After the first frame is handed to the screen: work on the main thread while that frame is still being
        // reported would hold back the report, and with it the start the system measures.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) viewTreeObserver.registerFrameCommitCallback(::prepare) else prepare()
    }

    override fun onDetachedFromWindow() {
        back.remove()
        stopTold.forEach { it() }
        stopTold = emptyList()
        super.onDetachedFromWindow()
    }

    // The place shut, back on the tab it was opened over (or [then], pressed on the bar while it was up).
    private fun closePlace(then: Tab = tab) {
        place = null
        placeBar.visibility = GONE
        canGoBack = false
        tab = then
        show()
        // Back from making the first one, or not: the core says which, and opens it.
        if (snapshot.open == null) Calls.send(Request.RefreshSandboxes)
    }

    // Shows the tab picked (or the place over it): visibility alone, so the board's list stays laid out under the rest.
    private fun show() {
        val web = place != null || tab.web
        shownBoard()
        webPane.visibility = if (web) VISIBLE else INVISIBLE
        // The page draws only while its pane shows (WebHost.shown); out of sight, a page left running asked for a frame
        // every vsync.
        if (!web && (WebHost.screen === screen || WebHost.screen == null)) WebHost.shown(false)
        val moreShown = place == null && tab == Tab.MORE
        if (moreShown) moreView().visibility = VISIBLE else more?.visibility = INVISIBLE
        standHere()
        if (place == null && tab.web) showSpot(spots[tab] ?: rootOf(tab))
        dock.picked(tileFor(tab, over = place != null), board = place == null && tab == Tab.AGENTS)
        // The glass blurs a native screen under it; a page stops above it, and is never replayed into the blur.
        dock.frosted(!web)
        dock.reveal()
        stepAside()
        padWeb()
        backOn()
        watch()
    }

    // By the route the page says it is on, never the one asked for: a conversation that does not load keeps its dock.
    private fun stepAside() {
        val window = resources.configuration
        val alone = takesTurns(window.screenWidthDp, window.smallestScreenWidthDp) && pastList(webRoute.orEmpty())
        dock.aside = place == null && tab == Tab.CONTACTS && alone
    }

    // A foldable opened or shut: the list stands beside the conversation, or not.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        stepAside()
    }

    // More lists the places views add to the open sandbox, and the board the cards that are no agent's: only the page can say
    // either, and it says them for the sandbox it stands on. One left on another is moved to this one, out of sight.
    private fun standHere() {
        val open = snapshot.open ?: return
        val stands = Sections.spoken ?: PageBoards.spoken ?: return
        if (place == null && !tab.web && stands != open) WebHost.show(root(Tab.WORKSPACE))
    }

    private fun count() {
        val open = snapshot.open
        val counts = snapshot.barCounts
        dock.counts(counts, open?.let { PageBoards.of(it).count } ?: 0, PageShells.now, open?.let(Sections::of).orEmpty())
        // Out of sight the page does not ask the computers what runs, which the core, asking, saw change.
        if (counts?.running == ran) return
        ran = counts?.running
        WebHost.tellShell()
    }

    // What the page says of its own frame moved: the dock's tiles and the sandbox sheet's say it.
    private fun toldShell() {
        count()
        more?.told()
    }

    // The page said what the board holds beside its agents, or that it stands on another sandbox than the open one.
    private fun told() {
        count()
        standHere()
    }

    private fun showSpot(spot: Spot) {
        keptDeep = spot.deep
        showWeb(spot.at)
    }

    // The WebView in this pane, moved to [path] unless it is already there.
    private fun showWeb(path: String) {
        if (WebHost.screen !== screen || webHolder.childCount == 0) {
            val page = WebHost.attach(screen)
            webHolder.addView(page, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            webRoute = null
        }
        WebHost.shown(true)
        if (path == webRoute) return WebHost.bar()
        awaiting = path
        WebHost.show(path)
    }

    // A route's first segment, its section: `/workspace/src?sandbox=…` is the workspace's.
    private fun section(path: String): String = path.substringBefore('?').substringBefore('#').trim('/').substringBefore('/')

    private fun rootOf(tab: Tab) = Spot(root(tab))

    private fun root(tab: Tab): String = WebActivity.onSandbox(tab.path ?: "/workspace", snapshot.open)

    private fun moreView(): MoreView =
        more ?: MoreView(activity, ::openPlace, places).also { view ->
            more = view
            view.visibility = INVISIBLE
            view.render(snapshot)
            view.dock(footprint)
            view.scrolled = dock::scrolled
            stage.addView(view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }

    private fun padWeb() = webPane.setPadding(bars.left, bars.top, bars.right, footprint)

    private fun leaving(): Boolean {
        if (place == null && !tab.web) return true
        val spot = place?.spot ?: spots[tab] ?: return !canGoBack
        return !canGoBack && !pastFirst(spot, place?.path ?: root(tab))
    }

    private fun settle() {
        for (pane in listOfNotNull(webPane, more)) {
            pane.translationX = 0f
            pane.alpha = 1f
        }
    }

    private fun watch() {
        val on = started && place == null && tab == Tab.AGENTS && snapshot.open != null && snapshot.session is SessionState.SignedIn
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
        // The New agent sheet first: what the dock's line grows into, and what a share or a shortcut opens.
        pieces.add(prepareNewAgent)
        pieces.add { sandboxSheet.prepare(snapshot) }
        pieces.add { accountSheet.prepare(email()) }
        pieces.add { awaySheet() }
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

    private fun warmWeb() = WebHost.warm(activity, root(Tab.WORKSPACE))

    // --- Redesign area 6: the New agent sheet over the shell -----------------------------------------------------------

    /** The New agent sheet came up over the dock, or went: the WebView waits until it is down. */
    fun sheetShown(up: Boolean) {
        sheetUp = up
        dock.under = up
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

    /** The board, on Agents, with the draft a New agent sheet is about to keep in view. */
    fun revealDrafts() {
        if (place != null) closePlace(Tab.AGENTS) else select(Tab.AGENTS)
        board.revealDrafts()
    }

    fun say(text: String) = board.say(text, null)

    /** Where the New agent sheet grows out of; null with no line on screen for it. */
    fun seed(): Seed? = dock.seed()

    /** What the New agent sheet holds unsent, which the line shows while it is down. */
    fun drafted(words: String) = dock.said(words)

    // A press anywhere but on the dock folds the tabs open over the board's line, and is still that press.
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN && event.y < dock.y + dock.height - footprint) dock.fold()
        return super.dispatchTouchEvent(event)
    }

    /** Where the board's Active lane begins on the screen, for the sheet to close into. */
    fun cardTop(): Int? = board.activeTop()

    /** Where its drafts do, or would. */
    fun draftsTop(): Int? = board.draftsTop()

    private fun put(state: Bundle, tabs: Set<Tab>) {
        if (state.getString(ROUTES_OF) == snapshot.open) {
            for (each in Tab.entries) state.getString("$ROUTE${each.name}")?.let { spots[each] = Spot(it, state.getBoolean("$DEEP${each.name}")) }
        }
        val saved = state.getString(TAB)?.let { name -> Tab.entries.firstOrNull { it.name == name } }
        if (saved != null && saved in tabs && saved != tab) select(saved)
        state.getString(PLACE_PATH)?.let { path ->
            showPlace(Place(path, state.getString(PLACE_TITLE).orEmpty(), Spot(state.getString(PLACE_AT) ?: path, state.getBoolean(PLACE_DEEP))))
        }
    }

    private fun showSandboxes() = sandboxSheet.show(snapshot)

    private fun showAccount() = accountSheet.show(email())

    // The moon's sheet (redesign area 3b): made after the first frame, as the others are.
    private fun awaySheet(): AwaySheet = awaySheet ?: AwaySheet(activity, ::openPlace).also {
        awaySheet = it
        it.prepare()
    }

    private fun showAway(away: WhenAway) = awaySheet().show(away)

    private fun email(): String? = (snapshot.session as? SessionState.SignedIn)?.content?.email

    private fun switchTo(sandbox: SandboxRow) = Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = sandbox.id)))

    /** A web place: the path it was opened on, the word pressed for it, and where its page is now. */
    private class Place(val path: String, val title: String, val spot: Spot = Spot(path))

    companion object {
        private const val TAB = "shell.tab"
        private const val ROUTE = "shell.route."
        private const val DEEP = "shell.deep."
        private const val ROUTES_OF = "shell.routesOf"
        private const val PLACE_PATH = "shell.place"
        private const val PLACE_TITLE = "shell.placeTitle"
        private const val PLACE_AT = "shell.placeAt"
        private const val PLACE_DEEP = "shell.placeDeep"
        // Home, the account's, names no sandbox (its Add sandbox dialog, a setup to finish).
        private const val HOME = "/home"
        private const val PEEK = 24f
        private const val FADE = 0.2f
        // The foot's fade, top to bottom: clear at the dock's top, nearly the canvas along the system's bars.
        private val FOOT_FADE = floatArrayOf(0f, 0.32f, 0.7f, 0.9f)
    }
}

/** Where the page of a web tab or a place is, and whether it is [deep]er than the one it was opened on. */
internal class Spot(var at: String, var deep: Boolean = false) {
    /**
     * The page says it is on [path], and whether it has a step back ([step]); [kept] where it was put back past its first
     * page. A step on the page it is already on (a sheet open over it) is Back's to take, and no other page to name.
     */
    fun routed(path: String, step: Boolean, kept: Boolean) {
        deep = kept || step && (deep || path != at)
        at = path
    }
}

/** Whether [spot] is another page than the [first] one, its sandbox and its place on the page aside. */
internal fun pastFirst(spot: Spot, first: String): Boolean = spot.deep && bare(spot.at) != bare(first)

/** Whether [path] is a page of the [open] sandbox, by the one of [sandboxes] it names; a page naming none is of any. */
internal fun ofSandbox(path: String, open: String?, sandboxes: List<SandboxRow>): Boolean {
    val named = sandboxNamed(path) ?: return true
    return (sandboxOfSegment(named, sandboxes)?.id ?: named) == open
}

/** The name on a place's bar: the word pressed for it, and past its first page what the page's head goes by, or its route. */
internal fun placeName(pressed: String, deep: Boolean, head: String, route: String): String =
    (if (deep) listOf(head, route, pressed) else listOf(pressed, head, route)).firstOrNull(String::isNotEmpty).orEmpty()

/** The tab of [shown] whose own page [path] is, if any. */
internal fun tabFor(path: String, shown: Set<Tab>): Tab? {
    val route = path.substringBefore('?').substringBefore('#')
    return shown.firstOrNull { tab -> tab.path != null && (route == tab.path || route.startsWith("${tab.path}/")) }
}

/** The tile the dock marks on [tab]: More, which lists the places no tab holds, while one of them stands [over] it. */
internal fun tileFor(tab: Tab, over: Boolean): Tab = if (over) Tab.MORE else tab

/**
 * Whether the page draws a list and what is open in it by turns on a window [width] dp wide whose short side is [short],
 * by the web's own line for a phone (`useDevice.ts`); on a wider one the list stays up beside it.
 */
internal fun takesTurns(width: Int, short: Int): Boolean = width < 768 || short < 600

/** Whether Contacts' page on [path] is past its list: a contact, or adding one. */
internal fun pastList(path: String): Boolean {
    val route = path.substringBefore('#')
    val page = route.substringBefore('?').trim('/')
    val adding = route.substringAfter('?', "").split('&').any { it.substringBefore('=') == "add" }
    return page.startsWith("messages/") || page == "messages" && adding
}

private fun bare(path: String): String {
    val route = path.substringBefore('#')
    val asks = route.substringAfter('?', "").split('&').filter { it.isNotEmpty() && !it.startsWith("sandbox=") }.sorted()
    return (listOf(route.substringBefore('?').trimEnd('/')) + asks).joinToString("&")
}
