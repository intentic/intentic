package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.ShapeDrawable
import android.graphics.drawable.shapes.RoundRectShape
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.graphics.createBitmap
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BarCounts
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui
import kotlin.math.ceil

/**
 * The root screens the bottom bar moves between: the web phone's rail (`MobileRail.vue`, `sectionTiles.ts`) turned along
 * the foot, its tiles in a fixed order. The web keeps a reader's pins (`railPins.ts`) in the page's own storage, which
 * the app cannot read without the page up, so the order is the rail's default one. A web tab's [path] is the page's
 * route, on the open sandbox.
 */
enum class Tab(val glyph: Int, val label: Int, val path: String?) {
    AGENTS(R.drawable.glyph_robot, R.string.shared_agents, null),
    WORKSPACE(R.drawable.glyph_folder, R.string.shared_workspace, "/workspace"),
    MESSAGES(R.drawable.glyph_users, R.string.sandbox_messages_view_title, "/messages"),
    RUN(R.drawable.glyph_play, R.string.run_view_title, "/ext/run"),
    MORE(R.drawable.glyph_ellipsis, R.string.shell_shell_desktop_more_sections, null),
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
 * The bar along the foot of the root screens: a tile per [Tab], the picked one raised on the hatched plate, each with
 * the count the core says for it (`Event.Counts`) and Run's turning mark while something runs. A count rebinds its own
 * tile only, and only invalidates it: nothing in the bar lays out when a number moves. The bar pads itself by the
 * gesture area below it, and casts its soft edge up over the screen.
 */
@SuppressLint("ViewConstructor")
class BottomBar(private val ui: Ui, private val pick: (Tab) -> Unit) : LinearLayout(ui.context) {
    private val tiles = Tab.entries.associateWith { tab -> TileView(ui, tab).apply { setOnClickListener { pick(tab) } } }
    private var counts: BarCounts? = null
    private var typing = false

    /** Off on a screen that is no root (a web place), where Back is the way out. The keyboard puts it away as well. */
    var wanted = true
        set(value) {
            field = value
            showOrHide()
        }

    init {
        orientation = HORIZONTAL
        background = BarFace(ui)
        setPadding(ui.dp(10), ui.dp(PAD_TOP), ui.dp(10), 0)
        for (tile in tiles.values) addView(tile, LayoutParams(0, ui.dp(TILE_HEIGHT), 1f))
        // The bar's own soft edge falls above it, over the screen.
        clipChildren = false
        ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(ui.dp(10) + bars.left, ui.dp(PAD_TOP), ui.dp(10) + bars.right, maxOf(bars.bottom, ui.dp(PAD_TOP)))
            typing = insets.isVisible(WindowInsetsCompat.Type.ime())
            showOrHide()
            insets
        }
    }

    private fun showOrHide() {
        val visibility = if (wanted && !typing) VISIBLE else GONE
        if (this.visibility != visibility) this.visibility = visibility
    }

    fun picked(tab: Tab) {
        for ((each, tile) in tiles) tile.picked = each == tab
    }

    /** Which tiles this reader has: Run for one who may run things, Messages for one shown threads. */
    fun shown(tabs: Set<Tab>) {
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

    private companion object {
        const val PAD_TOP = 6
        const val TILE_HEIGHT = 54
    }
}

/**
 * One tile: its glyph, on the raised and hatched plate while picked, its count in a pill at the plate's corner, and for
 * Run a turning mark at its foot. Glyph, plate and count are drawn here, so a new count is one invalidate; the mark is
 * its own view, shown or hidden without a layout and turned by its rotation, which redraws nothing but the window.
 */
@SuppressLint("ViewConstructor")
private class TileView(private val ui: Ui, private val tab: Tab) : FrameLayout(ui.context) {
    private val label = context.getString(tab.label)
    private val plate = ui.raisedFace(PLATE_RADIUS)
    private val glyph: Drawable = ui.icon(tab.glyph, R.color.muted)
    private val plateBox = RectF()
    private val badgeBox = RectF()
    private val badgeFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.badge) }
    private val badgeRing = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ui.color(R.color.bar)
        style = Paint.Style.STROKE
        strokeWidth = ui.px(4f)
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
            glyph.setTint(ui.color(if (value) R.color.content else R.color.muted))
            isSelected = value
            describe()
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

    // Whether the tile is on screen: the bar shown, the window too.
    private var seen = false
    private var turning = false

    // A twelfth of a turn at a time, a turn a second: 12 frames a second where a smooth turn drew 60 to 67 for as long as
    // anything ran, which is most of a working day. The mark is 11 dp, where a step of 30 degrees reads as turning.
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
        foreground = RippleDrawable(
            ColorStateList.valueOf(ui.color(R.color.primary_tint)),
            null,
            ShapeDrawable(RoundRectShape(FloatArray(8) { ui.px(PLATE_RADIUS) }, null, null)),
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

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val left = (w - ui.px(PLATE_WIDTH)) / 2
        val top = (h - ui.px(PLATE_HEIGHT)) / 2
        plateBox.set(left, top, left + ui.px(PLATE_WIDTH), top + ui.px(PLATE_HEIGHT))
        plate.setBounds(plateBox.left.toInt(), plateBox.top.toInt(), plateBox.right.toInt(), plateBox.bottom.toInt())
        (foreground as? RippleDrawable)?.setHotspotBounds(plate.bounds.left, plate.bounds.top, plate.bounds.right, plate.bounds.bottom)
        foreground?.bounds = plate.bounds
        val size = ui.dp(GLYPH)
        val gx = (w - size) / 2
        val gy = (h - size) / 2
        glyph.setBounds(gx, gy, gx + size, gy + size)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        // The turning mark at the plate's foot, inside its right edge (the mock's `.spin-mark`).
        val mark = mark ?: return
        val size = ui.dp(MARK)
        val x = (plateBox.right - ui.px(MARK_RIGHT)).toInt() - size
        val y = (plateBox.bottom - ui.px(MARK_BOTTOM)).toInt() - size
        mark.layout(x, y, x + size, y + size)
    }

    override fun onDraw(canvas: Canvas) {
        if (picked) plate.draw(canvas)
        glyph.draw(canvas)
        if (badgeText.isEmpty()) return
        // The count's pill at the plate's top right (`.badge`: 18 tall, 5 either side of its digits), ringed in the bar.
        val height = ui.px(BADGE_HEIGHT)
        val width = maxOf(height, badgeInk.measureText(badgeText) + ui.px(10f))
        val right = plateBox.right - ui.px(6f)
        val top = plateBox.top + ui.px(2f)
        badgeBox.set(right - width, top, right, top + height)
        val radius = height / 2
        canvas.drawRoundRect(badgeBox, radius, radius, badgeRing)
        canvas.drawRoundRect(badgeBox, radius, radius, badgeFill)
        val baseline = badgeBox.centerY() - (badgeInk.descent() + badgeInk.ascent()) / 2
        canvas.drawText(badgeText, badgeBox.centerX(), baseline, badgeInk)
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
        const val PLATE_WIDTH = 56f
        const val PLATE_HEIGHT = 44f
        const val PLATE_RADIUS = 14f
        const val GLYPH = 24
        const val BADGE_HEIGHT = 18f
        const val MARK = 11
        const val MARK_RIGHT = 9f
        const val MARK_BOTTOM = 5f
        const val STEP_DEGREES = 30f
        const val STEP_MS = 1000L / 12
    }
}

/**
 * The bar's ground: its fill, the hairline along its top, and the soft shade it casts up over the screen (the mock's
 * `0 -1px 0 var(--bar-edge), 0 -6px 12px -8px rgba(0,0,0,.18)`), drawn above its bounds; its parent leaves room.
 */
private class BarFace(private val ui: Ui) : Drawable() {
    private val fill = Paint().apply { color = ui.color(R.color.bar) }
    private val edge = Paint().apply { color = ui.color(R.color.bar_edge) }
    private val reach = ui.px(SHADE)
    // The shade, baked once as one column of it and stretched along the bar ([dev.intentic.app.ui.Baked]): drawn as a
    // gradient it cost the first frame a GPU program of its own. Its rows are the pixels the gradient's rect covered.
    private val shade = createBitmap(1, ceil(reach).toInt()).also {
        val deep = it.height.toFloat()
        val paint = Paint().apply { shader = LinearGradient(0f, deep - reach, 0f, deep, 0, SHADE_INK, Shader.TileMode.CLAMP) }
        Canvas(it).drawRect(0f, deep - reach, 1f, deep, paint)
    }
    private val shadeBox = android.graphics.Rect()

    override fun draw(canvas: Canvas) {
        val box = bounds
        shadeBox.set(box.left, box.top - shade.height, box.right, box.top)
        canvas.drawBitmap(shade, null, shadeBox, dev.intentic.app.ui.Baked.paint)
        canvas.drawRect(box, fill)
        canvas.drawRect(box.left.toFloat(), box.top.toFloat(), box.right.toFloat(), box.top + ui.px(1f), edge)
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: android.graphics.ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.OPAQUE", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = android.graphics.PixelFormat.OPAQUE

    private companion object {
        const val SHADE = 6f
        // rgba(0,0,0,.18) at the bar's edge, faded out over the blur's reach above it.
        const val SHADE_INK = 0x14000000
    }
}
