package dev.intentic.app.shell

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.ShapeDrawable
import android.graphics.drawable.shapes.RoundRectShape
import android.os.Build
import android.text.TextPaint
import android.text.TextUtils
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.annotation.RequiresApi
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BarCounts
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The root screens the dock moves between: the web phone's rail (`MobileRail.vue`, `sectionTiles.ts`) turned along the
 * foot, its tiles in a fixed order. The web keeps a reader's pins (`railPins.ts`) in the page's own storage, which the
 * app cannot read without the page up, so the order is the rail's default one. A web tab's [path] is the page's route,
 * on the open sandbox. [picked] is the glyph the picked tab wears: its outline with the closed shapes filled.
 */
enum class Tab(val glyph: Int, val picked: Int, val label: Int, val path: String?) {
    AGENTS(R.drawable.glyph_robot, R.drawable.glyph_robot_picked, R.string.shared_agents, null),
    WORKSPACE(R.drawable.glyph_folder, R.drawable.glyph_folder_picked, R.string.shared_workspace, "/workspace"),
    MESSAGES(R.drawable.glyph_users, R.drawable.glyph_users_picked, R.string.sandbox_messages_view_title, "/messages"),
    RUN(R.drawable.glyph_play, R.drawable.glyph_play_picked, R.string.run_view_title, "/ext/run"),
    MORE(R.drawable.glyph_ellipsis, R.drawable.glyph_ellipsis_picked, R.string.browsers_browsers_more, null),
    ;

    val web: Boolean get() = path != null
}

/**
 * The tabs this reader has on the open sandbox: none but Agents and More with none open; Workspace and Messages past a
 * guest, whose business is its own conversations; Run for a tier that may ship.
 */
fun tabsFor(snapshot: Snapshot): Set<Tab> {
    val role = snapshot.openSandbox?.role ?: return setOf(Tab.AGENTS, Tab.MORE)
    return buildSet {
        add(Tab.AGENTS)
        if (role != "guest") {
            add(Tab.WORKSPACE)
            add(Tab.MESSAGES)
        }
        if (SandboxSheet.atLeast(role, "maintainer")) add(Tab.RUN)
        add(Tab.MORE)
    }
}

/**
 * The dock along the foot of the root screens: a capsule of frosted glass floating over them, a tile per [Tab] with its
 * glyph over its name, the picked one on a raised bead that slides from tile to tile, its glyph filled and inked in the
 * link's colour. Each tile carries the core's count for it (`Event.Counts`), Run a turning mark while something runs; a
 * new count redraws its own tile and lays nothing out.
 *
 * The screens run under it, edge to edge. A native one (the board, More) shows through the glass blurred (API 31+;
 * before, the glass is the card's colour over the canvas), and the dock slides away as the reader scrolls on through
 * it ([scrolled]) and comes back on any scroll back, at either end, on a tab's press, and never goes while TalkBack
 * explores by touch. A web tab's page stops above it. [placed] tells the shell how much of the foot the dock keeps and
 * how far it has gone, which the board's New agent and its receipts follow. The keyboard puts it away.
 */
@SuppressLint("ViewConstructor")
class Dock(private val ui: Ui, private val pick: (Tab) -> Unit) : FrameLayout(ui.context) {
    private val capsule = Capsule(ui)
    private val tiles = Tab.entries.associateWith { tab -> TileView(ui, tab).apply { setOnClickListener { press(tab) } } }
    private var counts: BarCounts? = null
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

    /**
     * What the dock keeps of the window's foot (px from its bottom edge to the capsule's top, 0 while the keyboard is
     * up), what of that is the system's own bars, and how far the dock has slid off (0 to 1).
     */
    var placed: (footprint: Int, floor: Int, away: Float) -> Unit = { _, _, _ -> }
    private var floor = 0

    /** The screen the glass stands on, which it blurs on API 31+. */
    var backdrop: View?
        get() = capsule.backdrop
        set(value) {
            capsule.backdrop = value
        }

    init {
        clipChildren = false
        clipToPadding = false
        addView(capsule, LayoutParams(LayoutParams.MATCH_PARENT, ui.dp(HEIGHT), Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL))
        for (tile in tiles.values) capsule.addView(tile)
        capsule.moved = { bead -> for (tile in tiles.values) tile.lit = tile.cover(bead) }
        ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            // Above the gesture handle or the buttons, by a gap; a phone with neither keeps a margin of its own.
            val foot = if (bars.bottom > 0) bars.bottom + ui.dp(GAP) else ui.dp(MARGIN)
            view.setPadding(ui.dp(SIDE) + bars.left, 0, ui.dp(SIDE) + bars.right, foot)
            floor = bars.bottom
            typing = insets.isVisible(WindowInsetsCompat.Type.ime())
            val visibility = if (typing) GONE else VISIBLE
            if (this.visibility != visibility) this.visibility = visibility
            place()
            insets
        }
    }

    /** The footprint as it stands: the capsule and the room under it, or nothing while typing. */
    val footprint: Int get() = if (typing) 0 else ui.dp(HEIGHT) + paddingBottom

    fun picked(tab: Tab) {
        if (tab == picked) return
        val first = picked == null
        picked = tab
        for ((each, tile) in tiles) tile.picked = each == tab
        capsule.pick(tiles.getValue(tab), animate = !first && isLaidOut)
        reveal()
    }

    /** Which tiles this reader has: Run for one who may run things, Messages for one shown threads. */
    fun shown(tabs: Set<Tab>) {
        // A tile coming or going lays the capsule out again, which sets the bead under the picked tile where it now is.
        for ((tab, tile) in tiles) {
            val visibility = if (tab in tabs) VISIBLE else GONE
            if (tile.visibility != visibility) tile.visibility = visibility
        }
    }

    /** The open sandbox's counts: each tile whose number or mark moved is redrawn, alone. */
    fun counts(next: BarCounts?) {
        if (next == counts) return
        counts = next
        tiles.getValue(Tab.AGENTS).count = next?.agents?.toInt() ?: 0
        tiles.getValue(Tab.WORKSPACE).count = next?.workspace?.toInt() ?: 0
        tiles.getValue(Tab.MESSAGES).count = next?.messages?.toInt() ?: 0
        tiles.getValue(Tab.RUN).running = next?.running == true
        tiles.getValue(Tab.MORE).count = next?.more?.toInt() ?: 0
    }

    /** Whether what stands under the glass is a native screen, which it blurs, rather than a page that stops above it. */
    fun frosted(on: Boolean) = capsule.frosted(on)

    /**
     * A screen under the dock scrolled by [dy] px (positive toward its end): past a short run on toward the end the dock
     * slides away, and back past a short run toward the start. At either end it comes back, so the last card and the
     * tabs are never out of reach together.
     */
    fun scrolled(dy: Int, atStart: Boolean, atEnd: Boolean) {
        when (turn.scrolled(dy, atStart || exploring(), atEnd)) {
            true -> tuck()
            false -> reveal()
            null -> Unit
        }
        // Frosted, the glass shows what passes under it: drawn again with the screen, not a frame behind it.
        if (away < 1f && capsule.frosted) capsule.invalidate()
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

    // Slides the dock by how far it has gone (its capsule, the room under it and its drop's reach), and says so.
    private fun place() {
        translationY = away * (footprint + ui.dp(DROP_REACH))
        capsule.invalidate()
        placed(footprint, floor, away)
    }

    private fun press(tab: Tab) {
        if (tab != picked) performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        pick(tab)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        if (changed) placed(footprint, floor, away)
    }

    internal companion object {
        /** The capsule's height and its tiles'. */
        const val HEIGHT = 64
        /** Between the capsule and the window's sides. */
        const val SIDE = 16
        /** Above the system's gesture handle or buttons. */
        const val GAP = 8
        /** Under the capsule on a phone that reports no bars along its foot. */
        const val MARGIN = 14
        /** How far past the capsule's foot its drop falls, so a dock slid away leaves none of it in sight. */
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

/**
 * The words a dock tile shows of [label] in [room] px, and the largest size up to [base] they fit at, measured by
 * [wide] at [base]: the whole name where it fits at [least] or more, else its first word, at whatever size that fits
 * (which the dock never sets below [least]; past it, the words are cut short).
 */
internal fun fitName(label: String, room: Float, base: Float, least: Float, wide: (String) -> Float): Pair<String, Float> {
    fun largest(text: String): Float {
        val width = wide(text)
        return if (width <= room) base else base * room / width
    }
    val whole = largest(label)
    if (whole >= least) return label to whole
    val first = label.substringBefore(' ')
    return first to largest(first)
}

/**
 * The glass and what it holds: the tiles side by side, as many as are shown, each at most [SLOT] wide and the capsule no
 * wider than they need (two tiles do not stretch across a phone), centred. Under them it draws, in one pass: its drop,
 * the canvas, the screen behind it blurred and saturated a little (API 31+, while a native screen is there), the glass's
 * tint, its lit lip and hairline, and the bead under the picked tile, which slides with its leading edge ahead and its
 * trailing edge following, stretching as it goes and settling as it arrives.
 */
@SuppressLint("ViewConstructor")
private class Capsule(private val ui: Ui) : ViewGroup(ui.context) {
    var backdrop: View? = null

    /** Told where the bead is each time it moves, so the tiles under it light up as it passes. */
    var moved: (RectF) -> Unit = {}

    private val radius = ui.px(Dock.HEIGHT / 2f)
    private val box = RectF()
    private val outline = Path()
    private val drop = Shadow.of(ui.context, Lift.DOCK, Dock.HEIGHT / 2f, ui.night)
    private val ground = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.canvas) }
    private val glass = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.dock) }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
        color = ui.color(R.color.dock_edge)
    }
    private val lip = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
    }
    private val bounds = android.graphics.Rect()
    private val glassBlur: GlassBlur? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) GlassBlur(ui) else null

    /** Whether what stands under the glass is blurred into it: a native screen, on API 31+. */
    var frosted = false
        private set

    private val bead = Bead(ui)
    private val beadBox = RectF()
    private val from = RectF()
    private val to = RectF()
    private var target: View? = null
    private val travel = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = BEAD_MS
        addUpdateListener { stretch(it.animatedFraction) }
    }

    init {
        setWillNotDraw(false)
        clipChildren = false
        clipToPadding = false
        setPadding(ui.dp(INSET), 0, ui.dp(INSET), 0)
    }

    fun frosted(on: Boolean) {
        val next = on && glassBlur != null
        if (next == frosted) return
        frosted = next
        invalidate()
    }

    /** The bead to [tile]: sliding there from where it stood, or set there at once (the first pick, a new set of tabs). */
    fun pick(tile: View, animate: Boolean) {
        target = tile
        if (tile.width == 0) return
        slot(tile, to)
        if (!animate || beadBox.isEmpty) {
            travel.cancel()
            beadBox.set(to)
            moved(beadBox)
            invalidate()
            return
        }
        from.set(beadBox)
        travel.cancel()
        travel.start()
    }

    // The bead between [from] and [to] at [t]: the edge it leads with runs ahead on a quick curve, the other follows on a
    // slower one, so it stretches toward where it goes and settles there.
    private fun stretch(t: Float) {
        val right = to.centerX() > from.centerX()
        val lead = LEAD.getInterpolation(t)
        val trail = TRAIL.getInterpolation(t)
        val l = if (right) trail else lead
        val r = if (right) lead else trail
        beadBox.set(from.left + (to.left - from.left) * l, to.top, from.right + (to.right - from.right) * r, to.bottom)
        moved(beadBox)
        invalidate()
    }

    // The bead's place under a tile: inset from its slot.
    private fun slot(tile: View, into: RectF) {
        into.set(
            tile.left + ui.px(BEAD_X),
            tile.top + ui.px(BEAD_Y),
            tile.right - ui.px(BEAD_X),
            tile.bottom - ui.px(BEAD_Y),
        )
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val shown = (0 until childCount).count { getChildAt(it).visibility != GONE }
        val most = MeasureSpec.getSize(widthMeasureSpec)
        val wanted = shown * ui.dp(SLOT) + paddingLeft + paddingRight
        val width = min(most, min(wanted, ui.dp(WIDEST)))
        val height = MeasureSpec.getSize(heightMeasureSpec)
        val each = if (shown == 0) 0 else (width - paddingLeft - paddingRight) / shown
        for (at in 0 until childCount) {
            val child = getChildAt(at)
            if (child.visibility == GONE) continue
            child.measure(MeasureSpec.makeMeasureSpec(each, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
        }
        setMeasuredDimension(width, height)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        var x = paddingLeft
        for (at in 0 until childCount) {
            val child = getChildAt(at)
            if (child.visibility == GONE) continue
            child.layout(x, 0, x + child.measuredWidth, child.measuredHeight)
            x += child.measuredWidth
        }
        fitNames()
        target?.let { tile ->
            if (!travel.isRunning) {
                slot(tile, beadBox)
                moved(beadBox)
            }
        }
    }

    // One size for every name in the dock: the largest at which each fits its tile, whole where it fits at the least
    // size, else its first word ("Espacio de trabajo" is "Espacio"), never below that least size.
    private fun fitNames() {
        val tiles = (0 until childCount).mapNotNull { getChildAt(it) as? TileView }.filter { it.visibility != GONE && it.width > 0 }
        if (tiles.isEmpty()) return
        val least = ui.sp(LEAST_NAME_SP)
        val size = tiles.minOf { it.fit(least) }.coerceAtLeast(least)
        for (tile in tiles) tile.sized(size)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        box.set(0f, 0f, w.toFloat(), h.toFloat())
        outline.reset()
        outline.addRoundRect(box, radius, radius, Path.Direction.CW)
        // The lip: the hairline's top half lit, fading out down the rounded ends (the kit's `inset 0 1px 0`).
        lip.shader = LinearGradient(0f, 0f, 0f, h * LIP_DEPTH, ui.color(R.color.dock_lip), Color.TRANSPARENT, Shader.TileMode.CLAMP)
        bead.size(h)
    }

    override fun onDraw(canvas: Canvas) {
        bounds.set(0, 0, width, height)
        drop.draw(canvas, bounds)
        canvas.save()
        canvas.clipPath(outline)
        canvas.drawRect(box, ground)
        val behind = backdrop
        if (frosted && behind != null && glassBlur != null && canvas.isHardwareAccelerated) glassBlur.draw(canvas, this, behind)
        canvas.drawRect(box, glass)
        canvas.restore()
        val inner = ui.px(0.5f)
        canvas.drawRoundRect(inner, inner, width - inner, height - inner, radius - inner, radius - inner, edge)
        canvas.drawRoundRect(inner, inner, width - inner, height - inner, radius - inner, radius - inner, lip)
        if (!beadBox.isEmpty) bead.draw(canvas, beadBox)
    }

    private companion object {
        /** A tile's widest. */
        const val SLOT = 80
        /** The capsule's widest, on a tablet or a phone on its side. */
        const val WIDEST = 440
        /** Between the capsule's rounded ends and its first and last tile. */
        const val INSET = 6
        /** The bead, set in from its tile's slot. */
        const val BEAD_X = 3f
        const val BEAD_Y = 6f
        const val BEAD_MS = 360L
        /** How far down the capsule its lip's light reaches before it is gone. */
        const val LIP_DEPTH = 0.5f
        /** The least a tile's name is set at before it gives up words. */
        const val LEAST_NAME_SP = 9.5f
        val LEAD = PathInterpolator(0.2f, 0.9f, 0.3f, 1f)
        val TRAIL = PathInterpolator(0.55f, 0f, 0.25f, 1f)
    }
}

/**
 * The screen under the glass, blurred: a [RenderNode] that replays the screen's own drawing (its children's display
 * lists, not a copy of their pixels), set off so the part under the capsule lines up with it, then blurred and lifted in
 * saturation by the GPU. It is replayed at a quarter of the size and drawn back up four times: a blur leaves nothing a
 * quarter's pixels cannot hold. On the emulator's software GPU a fling under full-size blur ran 32 ms a frame at the
 * median and 57 to 65 at the 90th percentile; at a quarter it measured as the same dock with no blur at all, 32 and 48.
 * Recorded again whenever the capsule draws; the screen's views keep their own lists, so this costs the screen's top
 * level and the blur. Only a native screen is ever under it: a page stops above the dock, and a WebView's drawing is not
 * replayed twice.
 */
@RequiresApi(Build.VERSION_CODES.S)
private class GlassBlur(ui: Ui) {
    private val node = RenderNode("dock glass")
    private val reach = ui.dp(REACH)
    private val here = IntArray(2)
    private val there = IntArray(2)

    init {
        val blur = ui.px(BLUR) / SCALE
        val saturate = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(SATURATION) })
        node.setRenderEffect(RenderEffect.createChainEffect(RenderEffect.createColorFilterEffect(saturate), RenderEffect.createBlurEffect(blur, blur, Shader.TileMode.CLAMP)))
    }

    fun draw(canvas: Canvas, glass: View, behind: View) {
        glass.getLocationInWindow(here)
        behind.getLocationInWindow(there)
        val width = (glass.width + 2 * reach + SCALE - 1) / SCALE
        val height = (glass.height + 2 * reach + SCALE - 1) / SCALE
        node.setPosition(0, 0, width, height)
        val recording = node.beginRecording(width, height)
        try {
            recording.scale(1f / SCALE, 1f / SCALE)
            recording.translate((there[0] - here[0] + reach).toFloat(), (there[1] - here[1] + reach).toFloat())
            behind.draw(recording)
        } finally {
            node.endRecording()
        }
        canvas.save()
        canvas.translate(-reach.toFloat(), -reach.toFloat())
        canvas.scale(SCALE.toFloat(), SCALE.toFloat())
        canvas.drawRenderNode(node)
        canvas.restore()
    }

    private companion object {
        /** The blur's radius, dp: what is under the glass reads as colour and shape, never as words. */
        const val BLUR = 22f
        /** Past the capsule's edges, so the blur at them has what is beside it to spread rather than the edge itself. */
        const val REACH = 24
        /** A little more colour than the screen has, as frosted glass seems to: blurring greys what it spreads. */
        const val SATURATION = 1.5f
        /** The screen is replayed at 1 / SCALE of its size, and blurred there. */
        const val SCALE = 4
    }
}

/**
 * The bead under the picked tile: the house's raised plate ("a picked thing is raised", [Ui.raisedFace]) drawn live
 * rather than baked, since it changes width every frame as it slides: the raised gradient, its fine hatch, a lit lip
 * fading down its ends, a hairline, and its small drop.
 */
private class Bead(private val ui: Ui) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val hatch = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
        color = ui.color(R.color.raised_edge)
    }
    private val lip = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
    }
    private var drop: Shadow? = null
    private var radius = 0f
    private val inner = RectF()
    private val dropBox = android.graphics.Rect()

    init {
        val px = ui.px(1f)
        val period = HATCH_PERIOD * px
        val step = period / SQRT2
        val ink = ui.color(R.color.hatch)
        hatch.shader = LinearGradient(0f, 0f, step, step, intArrayOf(ink, ink, Color.TRANSPARENT, Color.TRANSPARENT), floatArrayOf(0f, px / period, px / period, 1f), Shader.TileMode.REPEAT)
    }

    /** Shaped for a capsule [height] px tall: its gradients run down it, wherever along it the bead goes. */
    fun size(height: Int) {
        val top = ui.px(BEAD_Y)
        val bottom = height - top
        radius = (bottom - top) / 2
        fill.shader = LinearGradient(0f, top, 0f, bottom, ui.color(R.color.raised_top), ui.color(R.color.raised_bottom), Shader.TileMode.CLAMP)
        lip.shader = LinearGradient(0f, top, 0f, top + radius, ui.color(R.color.raised_lip), Color.TRANSPARENT, Shader.TileMode.CLAMP)
        drop = Shadow.of(ui.context, Lift.RAISED, (bottom - top) / 2 / ui.px(1f), ui.night)
    }

    fun draw(canvas: Canvas, at: RectF) {
        val r = min(radius, min(at.width(), at.height()) / 2)
        drop?.let {
            dropBox.set(at.left.roundToInt(), at.top.roundToInt(), at.right.roundToInt(), at.bottom.roundToInt())
            it.draw(canvas, dropBox)
        }
        canvas.drawRoundRect(at, r, r, fill)
        canvas.drawRoundRect(at, r, r, hatch)
        val half = ui.px(0.5f)
        inner.set(at.left + half, at.top + half, at.right - half, at.bottom - half)
        canvas.drawRoundRect(inner, r - half, r - half, edge)
        canvas.drawRoundRect(inner, r - half, r - half, lip)
    }

    private companion object {
        const val BEAD_Y = 6f
        const val HATCH_PERIOD = 6f
        const val SQRT2 = 1.4142135f
    }
}

/**
 * One tile: its glyph over its name, lit as the bead covers it (the ink from muted to the link's, the glyph's shapes
 * filling), its count in a pill at the glyph's upper right, and for Run a turning mark at the glyph's foot. Glyph, name
 * and count are drawn here, so a new count is one invalidate; the mark is its own view, shown or hidden without a layout
 * and turned by its rotation, which redraws nothing but the window. A press sinks its face a little and lets it spring
 * back.
 */
@SuppressLint("ViewConstructor")
private class TileView(private val ui: Ui, private val tab: Tab) : FrameLayout(ui.context) {
    private val label = context.getString(tab.label)
    private val outline: Drawable = ui.icon(tab.glyph, R.color.muted)
    private val filled: Drawable = ui.icon(tab.picked, R.color.link)
    private val rest = ui.color(R.color.muted)
    private val lead = ui.color(R.color.link)
    private val name = TextPaint(ui.paint(Ui.Type(LABEL_SP, 500, 1f), rest)).apply {
        textAlign = Paint.Align.CENTER
        // The dock's height is fixed: its names grow with the reader's text size up to a point, as a tab bar's do.
        textSize = min(ui.sp(LABEL_SP), ui.px(LABEL_SP * MOST_SCALE))
    }
    private val base = name.textSize
    private var words: String = label
    private var shownName: CharSequence = label
    private var nameY = 0f
    private val badgeBox = RectF()
    private val badgeFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.badge) }
    private val badgeRing = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ColorUtils.compositeColors(ui.color(R.color.dock), ui.color(R.color.canvas))
        style = Paint.Style.STROKE
        strokeWidth = ui.px(3f)
    }
    private val badgeInk = ui.paint(BADGE_TYPE, ui.color(R.color.badge_content)).apply { textAlign = Paint.Align.CENTER }
    private var badgeText = ""
    private val mark: ImageView? = if (tab == Tab.RUN) {
        ImageView(context).apply {
            setImageDrawable(context.getDrawable(R.drawable.spin_mark))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            visibility = INVISIBLE
        }
    } else {
        null
    }

    var picked = false
        set(value) {
            if (field == value) return
            field = value
            isSelected = value
            describe()
        }

    /** How much of the tile the bead covers, 0 to 1: its ink and its glyph's fill follow. */
    var lit = 0f
        set(value) {
            if (field == value) return
            field = value
            val ink = ColorUtils.blendARGB(rest, lead, value)
            outline.setTint(ink)
            name.color = ink
            filled.alpha = (value * 255).roundToInt()
            invalidate()
        }

    var count = 0
        set(value) {
            if (field == value) return
            field = value
            badgeText = if (value <= 0) "" else badgeFigure(value)
            describe()
            invalidate()
        }

    var running = false
        set(value) {
            if (field == value) return
            field = value
            mark?.visibility = if (value) VISIBLE else INVISIBLE
            turn()
            describe()
        }

    // Whether the tile is on screen: the dock shown, the window too.
    private var seen = false
    private var turning = false

    // A twelfth of a turn at a time, a turn a second: 12 frames a second where a smooth turn drew 60 to 67 for as long as
    // anything ran, which is most of a working day. The mark is 10 dp, where a step of 30 degrees reads as turning.
    private val step = object : Runnable {
        override fun run() {
            val mark = mark ?: return
            mark.rotation = (mark.rotation + STEP_DEGREES) % 360f
            postDelayed(this, STEP_MS)
        }
    }

    init {
        setWillNotDraw(false)
        isClickable = true
        isFocusable = true
        filled.alpha = 0
        // A press spreads from the finger within the bead's shape; with a keyboard, the same shape marks the focus.
        foreground = RippleDrawable(
            ColorStateList.valueOf(ui.color(R.color.primary_tint)),
            null,
            ShapeDrawable(RoundRectShape(FloatArray(8) { ui.px(Dock.HEIGHT / 2f) }, null, null)),
        )
        mark?.let { addView(it, LayoutParams(ui.dp(MARK), ui.dp(MARK))) }
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Button::class.java.name
                info.isSelected = picked
            }
        }
        describe()
    }

    /** How much of this tile [bead] covers, 0 to 1. */
    fun cover(bead: RectF): Float {
        if (visibility != VISIBLE || width == 0) return 0f
        val overlap = min(bead.right, right.toFloat()) - max(bead.left, left.toFloat())
        return (overlap / width).coerceIn(0f, 1f)
    }

    /**
     * The largest size, up to the name's own, at which this tile's name fits its width: the whole name where it fits at
     * [least], else its first word. Which of the two is kept for [sized].
     */
    fun fit(least: Float): Float {
        name.textSize = base
        val (shown, size) = fitName(label, (width - ui.dp(NAME_ROOM)).toFloat(), base, least, name::measureText)
        words = shown
        return size
    }

    /** The name set at [size] (the dock's one size for all), the glyph and it centred as one stack. */
    fun sized(size: Float) {
        name.textSize = size
        val drawn = Triple(size, words, width to height)
        if (drawn == laid) return
        laid = drawn
        val glyph = ui.dp(GLYPH)
        val stack = glyph + ui.dp(NAME_GAP) + (name.descent() - name.ascent())
        val top = ((height - stack) / 2).roundToInt()
        val gx = (width - glyph) / 2
        outline.setBounds(gx, top, gx + glyph, top + glyph)
        filled.bounds = outline.bounds
        nameY = top + glyph + ui.dp(NAME_GAP) - name.ascent()
        shownName = TextUtils.ellipsize(words, name, (width - ui.dp(NAME_ROOM)).toFloat(), TextUtils.TruncateAt.END)
        placeMark()
        invalidate()
    }

    // The size, words and box the name was last set for: the capsule sets it on every layout, which mostly changes none.
    private var laid: Triple<Float, String, Pair<Int, Int>>? = null

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val inset = ui.dp(BEAD_X)
        val y = ui.dp(BEAD_Y)
        foreground?.setBounds(inset, y, w - inset, h - y)
        (foreground as? RippleDrawable)?.setHotspotBounds(inset, y, w - inset, h - y)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = placeMark()

    // The turning mark at the glyph's lower right, over its corner.
    private fun placeMark() {
        val mark = mark ?: return
        val size = ui.dp(MARK)
        val glyph = outline.bounds
        val x = glyph.right - size / 2
        val y = glyph.bottom - size / 2 - ui.dp(1)
        mark.layout(x, y, x + size, y + size)
    }

    override fun onDraw(canvas: Canvas) {
        outline.draw(canvas)
        if (filled.alpha > 0) filled.draw(canvas)
        canvas.drawText(shownName, 0, shownName.length, width / 2f, nameY, name)
        if (badgeText.isEmpty()) return
        // The count's pill over the glyph's upper right (`.badge`, a size smaller), ringed in the glass.
        val glyph = outline.bounds
        val height = ui.px(BADGE_HEIGHT)
        val badgeWidth = max(height, badgeInk.measureText(badgeText) + ui.px(8f))
        val left = glyph.exactCenterX() + ui.px(3f)
        val top = glyph.top - ui.px(5f)
        badgeBox.set(left, top, left + badgeWidth, top + height)
        val radius = height / 2
        canvas.drawRoundRect(badgeBox, radius, radius, badgeRing)
        canvas.drawRoundRect(badgeBox, radius, radius, badgeFill)
        val baseline = badgeBox.centerY() - (badgeInk.descent() + badgeInk.ascent()) / 2
        canvas.drawText(badgeText, badgeBox.centerX(), baseline, badgeInk)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> animate().scaleX(PRESSED).scaleY(PRESSED).setDuration(SINK_MS).setInterpolator(null).start()
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> animate().scaleX(1f).scaleY(1f).setDuration(SPRING_MS).setInterpolator(SPRING).start()
        }
        return super.onTouchEvent(event)
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        seen = isVisible
        turn()
    }

    // The mark turns only while something runs and the tile is on screen.
    private fun turn() {
        if (mark == null) return
        val on = running && seen
        if (on == turning) return
        turning = on
        removeCallbacks(step)
        if (on) postDelayed(step, STEP_MS)
    }

    private fun describe() {
        val parts = listOfNotNull(label, badgeText.takeIf { it.isNotEmpty() }, if (running) context.getString(R.string.shared_running) else null)
        contentDescription = parts.joinToString(", ")
    }

    private companion object {
        const val GLYPH = 22
        const val NAME_GAP = 4
        /** A name's size, and the most it grows with the reader's text size. */
        const val LABEL_SP = 11f
        const val MOST_SCALE = 1.3f
        /** What a name leaves of its tile's width. */
        const val NAME_ROOM = 10
        const val BADGE_HEIGHT = 16f
        const val MARK = 10
        const val BEAD_X = 3
        const val BEAD_Y = 6
        const val PRESSED = 0.9f
        const val SINK_MS = 90L
        const val SPRING_MS = 320L
        val SPRING = android.view.animation.OvershootInterpolator(2.2f)
        const val STEP_DEGREES = 30f
        const val STEP_MS = 1000L / 12
        /** A tile's count: 10, semibold, set tight in its pill. */
        val BADGE_TYPE = Ui.Type(10f, 600, 1f)
    }
}
