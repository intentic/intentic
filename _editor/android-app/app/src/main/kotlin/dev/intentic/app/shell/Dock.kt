package dev.intentic.app.shell

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BarCounts
import dev.intentic.app.state.Snapshot
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Settle
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.between
import kotlin.math.abs

/**
 * The root screens the dock moves between: the web phone's rail (`MobileRail.vue`, `sectionTiles.ts`) turned along the
 * foot, its tiles in a fixed order. The web keeps a reader's pins (`railPins.ts`) in the page's own storage, which the
 * app cannot read without the page up, so the order is the rail's default one. A web tab's [path] is the page's route,
 * on the open sandbox, in the form the page tells the app addresses in (`legacyPathOf`), where Contacts is still
 * `/messages`. [picked] is the glyph the picked tab wears: its outline with the closed shapes filled. [label] is
 * its name in the open sandbox's words: Agents and Workspace, or Assistants and Files.
 */
enum class Tab(val glyph: Int, val picked: Int, val path: String?, val label: (Vocabulary) -> Int) {
    AGENTS(R.drawable.glyph_robot, R.drawable.glyph_robot_picked, null, Vocabulary::agents),
    WORKSPACE(R.drawable.glyph_folder, R.drawable.glyph_folder_picked, "/workspace", Vocabulary::workspace),
    CONTACTS(R.drawable.glyph_users, R.drawable.glyph_users_picked, "/messages", { R.string.sandbox_contacts_view_title }),
    RUN(R.drawable.glyph_apps, R.drawable.glyph_apps_picked, "/ext/run", { R.string.run_view_title }),
    MORE(R.drawable.glyph_ellipsis, R.drawable.glyph_ellipsis_picked, null, { R.string.browsers_browsers_more }),
    ;

    val web: Boolean get() = path != null
}

/**
 * The tabs this reader has on the open sandbox: none but Agents and More with none open; Workspace and Contacts past a
 * guest, whose business is its own conversations; Run for a tier that may ship.
 */
fun tabsFor(snapshot: Snapshot): Set<Tab> {
    val role = snapshot.openSandbox?.role ?: return setOf(Tab.AGENTS, Tab.MORE)
    return buildSet {
        add(Tab.AGENTS)
        if (role != "guest") {
            add(Tab.WORKSPACE)
            add(Tab.CONTACTS)
        }
        if (SandboxSheet.atLeast(role, "maintainer")) add(Tab.RUN)
        add(Tab.MORE)
    }
}

/**
 * The dock along the foot of the root screens: one row of frosted glass floating over them, holding the tabs and the line
 * a new agent is asked for in ([AskLine]). On the board the line has the row and the tabs are folded into a circle about
 * the picked one, a press from being opened over it; on every other screen the tabs are open and the line is a plus at
 * their end. A press elsewhere, a scroll or Back folds them again. Where both fit (a tablet, a phone on its side) both
 * stay open. With nothing to ask here (a search, the archive) the tabs have the row to themselves.
 *
 * A tile per [Tab] with its glyph over its name, the picked one marked by nothing but its glyph filled and its glyph and
 * name inked in the link's colour, faded in as the last one fades out: no plate, ring or pill behind it. Each tile
 * carries the core's count for it (`Event.Counts`), or what the page says of the web's own tile ([PageShell]), and a
 * turning mark while something runs there; a new count redraws its own tile and lays nothing out.
 *
 * The screens run under it, edge to edge. A native one (the board, More) shows through the glass blurred (API 31+;
 * before, the glass is the card's colour over the canvas). It stands still over the board; under More it slides away as
 * the reader scrolls on through it ([scrolled]) and comes back on any scroll back, at either end, on a tab's press, and
 * never goes while TalkBack explores by touch. A web tab's page stops above it. [placed] tells the shell how much of the
 * foot the dock keeps and how far it has gone. The keyboard puts it away.
 */
@SuppressLint("ViewConstructor")
class Dock(private val ui: Ui, private val pick: (Tab) -> Unit, write: () -> Unit, dictate: () -> Unit) : FrameLayout(ui.context) {
    private val glasses = listOf(Glass(ui, HEIGHT), Glass(ui, HEIGHT))
    private val capsule = Capsule(ui, glasses[0])
    private val line = AskLine(ui, glasses[1], write, dictate)
    private val row = Row(ui, capsule, line)
    private val tiles = Tab.entries.associateWith { tab -> TileView(ui, tab).apply { setOnClickListener { press(tab) } } }
    private var counts: BarCounts? = null
    private var beside = 0
    private var page: PageShell? = null
    private var doors: List<Section> = emptyList()
    private var typing = false
    private var picked: Tab? = null
    private val access = context.getSystemService(AccessibilityManager::class.java)

    // How far it has gone, 0 shown to 1 away; where it is going; and the scroll run that turns it.
    private var away = 0f
    private var tucked = false
    private val turn = ScrollTurn(ui.dp(TURN_RUN))
    private val slide = ValueAnimator().apply {
        addUpdateListener {
            away = it.animatedValue as Float
            place()
        }
    }

    // Whether the line has this screen's row (the board), and whether the reader opened the tabs over it.
    private var home = true
    private var folding = 0f
    private val fold = ValueAnimator().apply {
        duration = Settle.MS
        interpolator = Settle
        addUpdateListener { row.open = it.animatedValue as Float }
    }

    /** Whether the reader has the tabs open over the line, which a press elsewhere, a scroll and Back fold again. */
    var opened = false
        private set(value) {
            if (field == value) return
            field = value
            turned()
        }

    /** Told as [opened] changes. */
    var turned: () -> Unit = {}

    /**
     * What the dock keeps of the window's foot (px from its bottom edge to the row's top, 0 while the keyboard is
     * up), what of that is the system's own bars, and how far the dock has slid off (0 to 1).
     */
    var placed: (footprint: Int, floor: Int, away: Float) -> Unit = { _, _, _ -> }
    private var floor = 0

    /** The screen the glass stands on, which it blurs on API 31+. */
    var backdrop: View?
        get() = glasses[0].backdrop
        set(value) {
            for (glass in glasses) glass.backdrop = value
        }

    init {
        clipChildren = false
        clipToPadding = false
        addView(row, LayoutParams(LayoutParams.MATCH_PARENT, ui.dp(HEIGHT), Gravity.BOTTOM))
        for (tile in tiles.values) capsule.addView(tile)
        ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            // Above the gesture handle or the buttons, by a gap; a phone with neither keeps a margin of its own.
            val foot = if (bars.bottom > 0) bars.bottom + ui.dp(GAP) else ui.dp(MARGIN)
            // A narrow phone gives the row what it can: five names stand beside the plus there.
            val side = ui.dp(if (resources.configuration.screenWidthDp < NARROW) NARROW_SIDE else SIDE)
            view.setPadding(side + bars.left, 0, side + bars.right, foot)
            floor = bars.bottom
            typing = !under && insets.isVisible(WindowInsetsCompat.Type.ime())
            appear()
            insets
        }
    }

    /** No sandbox is open, and nothing the tiles lead to is there without one: the dock is not either. */
    var idle = false
        set(value) {
            if (field == value) return
            field = value
            appear()
        }

    /** A conversation has the whole screen, its own arrow the way back: the dock steps aside until it is left. */
    var aside = false
        set(value) {
            if (field == value) return
            field = value
            appear()
        }

    /** The New agent sheet stands over the dock and has the keyboard: the dock stays as it is under it, for the sheet to go back into. */
    var under = false

    /** The footprint as it stands: the row and the room under it, nothing while typing, the system's bars alone while idle or aside. */
    val footprint: Int get() = if (typing) 0 else if (idle || aside) floor else ui.dp(HEIGHT) + paddingBottom

    private fun appear() {
        val visibility = if (typing || idle || aside) GONE else VISIBLE
        if (this.visibility != visibility) this.visibility = visibility
        place()
    }

    /** [tab] is on screen; [board] where that is the board, whose row the line has. */
    fun picked(tab: Tab, board: Boolean) {
        home = board
        opened = false
        if (tab != picked) {
            val first = picked == null
            picked = tab
            for ((each, tile) in tiles) tile.pick(each == tab, animate = !first && isLaidOut)
            capsule.picked = tiles.getValue(tab)
        }
        settle()
        reveal()
    }

    /** Which tiles this reader has: Run for one who may run things, Contacts for one shown threads. */
    fun shown(tabs: Set<Tab>) {
        for ((tab, tile) in tiles) {
            // Out of sight while folded is the row's to say; which there are at all is said here.
            val there = tile.visibility != GONE
            if (there != tab in tabs) tile.visibility = if (tab in tabs) VISIBLE else GONE
        }
    }

    /**
     * The open sandbox's counts, as the core has them and [beside] them what its board holds that is no agent's, which only
     * the page can count: each tile whose number or mark moved is redrawn, alone. [page] is what the page says of its own
     * tiles, which goes before the core's word once it has spoken; [doors] the places More lists, whose counts it wears.
     */
    fun counts(next: BarCounts?, beside: Int = 0, page: PageShell? = null, doors: List<Section> = emptyList()) {
        if (next == counts && beside == this.beside && page == this.page && doors == this.doors) return
        counts = next
        this.beside = beside
        this.page = page
        this.doors = doors
        tiles.getValue(Tab.AGENTS).count = next?.let { it.agents.toInt() + beside } ?: 0
        // A hands-off sandbox saves its files itself: which of them it is stuck on only the page says (needsLook.ts).
        tiles.getValue(Tab.WORKSPACE).badge = if (page != null) TileBadge.of(page.workspace) else TileBadge(if (next?.handsOff == true) 0 else next?.workspace?.toInt() ?: 0)
        tiles.getValue(Tab.WORKSPACE).running = page?.workspace?.turns == true
        tiles.getValue(Tab.CONTACTS).count = next?.messages?.toInt() ?: 0
        tiles.getValue(Tab.RUN).badge = TileBadge.of(page?.run)
        tiles.getValue(Tab.RUN).running = if (page != null) page.run?.turns == true else next?.running == true
        tiles.getValue(Tab.MORE).badge = TileBadge.together(
            listOf(TileBadge(next?.more?.toInt() ?: 0), TileBadge.of(page?.connections)) + doors.map { TileBadge(it.count, it.tone) },
        )
        tiles.getValue(Tab.MORE).running = page?.connections?.turns == true
        // Folded, the board's tile says for the ones behind it that something waits there.
        tiles.getValue(Tab.AGENTS).others = listOf(Tab.WORKSPACE, Tab.CONTACTS, Tab.RUN, Tab.MORE).any { tiles.getValue(it).badge.owed }
    }

    /** The tabs and the line in the open sandbox's words. */
    fun speaks(words: Vocabulary) {
        for (tile in tiles.values) tile.speaks(words)
        line.speaks(words)
    }

    // ---- The line.

    /** Whether a new agent can be asked for on the screen that shows. */
    fun asks(on: Boolean) {
        if (row.asks == on) return
        row.asks = on
        settle()
    }

    /** What waits in the composer unsent, which the line shows. */
    fun said(unsent: String) = line.said(unsent)

    /** Where the New agent sheet grows out of, and goes back into; null while there is no line on screen. */
    fun seed(): Seed? = if (row.asks && isShown && line.width > 0) line.seed() else null

    // The tabs open or folded, as the screen and the reader have them: moved there, or put there where nothing shows it yet.
    private fun settle() {
        val to = if (row.asks && home && !opened) 0f else 1f
        if (to == folding) return
        folding = to
        fold.cancel()
        if (!isLaidOut || !isShown) {
            row.open = to
            return
        }
        fold.setFloatValues(row.open, to)
        fold.start()
    }

    /** The tabs folded again, if the reader had them open over the line. */
    fun fold() {
        if (!opened) return
        opened = false
        settle()
    }

    // ---- The glass and the scroll under it.

    /** Whether what stands under the glass is a native screen, which it blurs, rather than a page that stops above it. */
    fun frosted(on: Boolean) {
        var changed = false
        for (glass in glasses) changed = glass.frosted(on) || changed
        if (changed) redraw()
    }

    private fun redraw() {
        capsule.invalidate()
        line.invalidate()
    }

    /** The board was drawn [dy] px further under the dock, which stands still: a scroll folds open tabs, rows laid out anew (0) do not. */
    fun passed(dy: Int) {
        if (dy != 0) fold()
        // Frosted, the glass shows what passes under it: drawn again with the screen, not a frame behind it.
        if (glasses[0].frosted) redraw()
    }

    /**
     * A screen under the dock scrolled by [dy] px (positive toward its end): past a short run on toward the end the dock
     * slides away, and back past a short run toward the start. At either end it comes back, so the last row and the
     * tabs are never out of reach together.
     */
    fun scrolled(dy: Int, atStart: Boolean, atEnd: Boolean) {
        when (turn.scrolled(dy, atStart || exploring(), atEnd)) {
            true -> tuck()
            false -> reveal()
            null -> Unit
        }
        if (away < 1f && glasses[0].frosted) redraw()
    }

    /** Back in sight, from wherever it went. */
    fun reveal() = go(false)

    private fun tuck() = go(true)

    private fun go(off: Boolean) {
        if (off == tucked) return
        tucked = off
        slide.cancel()
        slide.setFloatValues(away, if (off) 1f else 0f)
        // Out quickly and accelerating, as a thing that gets out of the way; back decelerating, as a thing arriving.
        slide.interpolator = if (off) EXIT else ENTER
        slide.duration = ((if (off) EXIT_MS else ENTER_MS) * abs((if (off) 1f else 0f) - away)).toLong().coerceAtLeast(1)
        slide.start()
    }

    private fun exploring(): Boolean = access?.isTouchExplorationEnabled == true

    // Slides the dock by how far it has gone (its row, the room under it and its drop's reach), and says so.
    private fun place() {
        translationY = away * (footprint + ui.dp(DROP_REACH))
        redraw()
        placed(footprint, floor, away)
    }

    // Folded, the one tile there is opens the rest: which one it is about is already on the screen.
    private fun press(tab: Tab) {
        if (row.folds && folding == 0f) {
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            opened = true
            settle()
            return
        }
        if (tab != picked) performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        pick(tab)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        if (changed) placed(footprint, floor, away)
    }

    internal companion object {
        /** The row's height, its tiles', and each circle's width. */
        const val HEIGHT = 60
        /** Between the row and the window's sides, and on a phone narrower than [NARROW]. */
        const val SIDE = 16
        const val NARROW_SIDE = 12
        const val NARROW = 400
        /** Above the system's gesture handle or buttons. */
        const val GAP = 8
        /** Under the row on a phone that reports no bars along its foot. */
        const val MARGIN = 14
        /** How far past the row's foot its drop falls, so a dock slid away leaves none of it in sight. */
        const val DROP_REACH = 36
        /** A run of scrolling one way that turns the dock, small enough to follow a flick, large enough to ignore a tremor. */
        const val TURN_RUN = 24
        const val EXIT_MS = 200L
        const val ENTER_MS = 260L
        val EXIT = PathInterpolator(0.3f, 0f, 0.8f, 0.15f)
        val ENTER = PathInterpolator(0.05f, 0.7f, 0.1f, 1f)
    }
}

/**
 * Which way a run of scrolling turns the dock: away once the reader has scrolled more than [far] px on toward the end,
 * back once they have scrolled more than [far] back, and back at either end. A run starts again whenever the scroll
 * turns, so a tremor either way moves nothing. True for away, false for back, null for neither.
 */
internal class ScrollTurn(private val far: Int) {
    private var run = 0

    fun scrolled(dy: Int, atStart: Boolean, atEnd: Boolean): Boolean? {
        if (atStart || atEnd) {
            run = 0
            return false
        }
        if (dy == 0) return null
        if ((dy > 0) != (run > 0)) run = 0
        run += dy
        return when {
            run > far -> true
            run < -far -> false
            else -> null
        }
    }
}
