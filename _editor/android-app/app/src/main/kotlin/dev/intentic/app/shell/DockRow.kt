package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.view.ViewGroup
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.between
import dev.intentic.app.ui.part
import kotlin.math.min

/**
 * The tabs' half of the row: the tiles side by side on their [glass], each at most [Dock.SLOT] wide. Folded ([open] at 0)
 * the glass is a circle about the picked tile alone, which says with a dot that something waits behind another; opened,
 * it runs out to its laid-out width and uncovers the rest. The tiles are laid out once, where they stand open: folding
 * moves and fades them, and lays nothing out.
 */
@SuppressLint("ViewConstructor")
internal class Capsule(private val ui: Ui, private val glass: Glass) : ViewGroup(ui.context) {
    /** How far the tabs are open, 0 to 1. */
    var open = 1f
        set(value) {
            if (field == value) return
            field = value
            pose()
        }

    /** The tile the folded circle is about. */
    var picked: TileView? = null
        set(value) {
            if (field === value) return
            field = value
            pose()
        }

    init {
        setWillNotDraw(false)
        clipChildren = false
        clipToPadding = false
        setPadding(ui.dp(INSET), 0, ui.dp(INSET), 0)
    }

    /** As wide as its shown tiles want it. */
    fun wanted(): Int = min((0 until childCount).count { getChildAt(it).visibility != GONE } * ui.dp(SLOT) + paddingLeft + paddingRight, ui.dp(WIDEST))

    private val right: Float get() = between(height.toFloat(), width.toFloat(), open)

    // Folded, the picked tile stands in the middle of the circle and the others are out of sight and out of reach.
    private fun pose() {
        val about = picked
        val shift = if (about == null || about.width == 0) 0f else (height / 2f - (about.left + about.right) / 2f) * (1f - open)
        for (at in 0 until childCount) {
            val tile = getChildAt(at) as? TileView ?: continue
            if (tile.visibility == GONE) continue
            tile.translationX = shift
            if (tile === about) {
                tile.alpha = 1f
                tile.visibility = VISIBLE
                tile.folded = open < 0.5f
                tile.gathered = 1f - open
                continue
            }
            tile.folded = false
            tile.gathered = 0f
            tile.alpha = part(open, 0.1f, 0.7f)
            tile.visibility = if (open > 0f) VISIBLE else INVISIBLE
        }
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val shown = (0 until childCount).count { getChildAt(it).visibility != GONE }
        val width = MeasureSpec.getSize(widthMeasureSpec)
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
        pose()
    }

    // One size for every name in the dock: the largest at which each fits its tile, whole where it fits at the least
    // size, else its first word ("Espacio de trabajo" is "Espacio"), never below that least size.
    private fun fitNames() {
        val tiles = (0 until childCount).mapNotNull { getChildAt(it) as? TileView }.filter { it.visibility != GONE && it.width > 0 }
        if (tiles.isEmpty()) return
        // Not grown with the reader's text size, as no room for it does. (2026-12-25) At a large one it passed the size
        // the names are held to, and "Agents" was drawn as a larger "Age…".
        val least = dockType(ui.sp(LEAST_NAME_SP), ui.px(LEAST_NAME_SP), most = 1f)
        val size = tiles.minOf { it.fit(least) }.coerceAtLeast(least)
        for (tile in tiles) tile.sized(size)
    }

    override fun onDraw(canvas: Canvas) = glass.draw(canvas, this, 0f, right)

    override fun dispatchDraw(canvas: Canvas) {
        if (open == 1f) return super.dispatchDraw(canvas)
        canvas.save()
        glass.clip(canvas, this, 0f, right)
        super.dispatchDraw(canvas)
        canvas.restore()
    }

    private companion object {
        /** A tile's widest. */
        const val SLOT = 80
        /** The tabs' widest, on a tablet or a phone on its side. */
        const val WIDEST = 440
        /** Between the glass's rounded ends and its first and last tile. */
        const val INSET = 4
        /** The least a tile's name is set at before it gives up words: what five of them fit beside the plus on a phone 360 dp wide. */
        const val LEAST_NAME_SP = 9f
    }
}

/**
 * The foot's row ([footRow]): the tabs and the [AskLine], side by side where there is room for both, else one of them open
 * and the other a circle ([open], 0 for the line and 1 for the tabs), centred.
 */
@SuppressLint("ViewConstructor")
internal class Row(private val ui: Ui, private val tabs: Capsule, private val line: AskLine) : ViewGroup(ui.context) {
    /** Whether a new agent can be asked for here: without it the tabs have the row. */
    var asks = false
        set(value) {
            if (field == value) return
            field = value
            line.visibility = if (value) VISIBLE else INVISIBLE
            requestLayout()
        }

    var open = 0f
        set(value) {
            field = value
            pose()
        }

    private var shape = FootRow(0, 0, 0, folds = true)

    /** Whether the two take turns. */
    val folds: Boolean get() = shape.folds

    init {
        clipChildren = false
        clipToPadding = false
        addView(tabs)
        addView(line)
        line.visibility = INVISIBLE
    }

    // Side by side, both stay as they are; the tabs alone still run out to their whole width as the line goes.
    private fun pose() {
        val both = asks && !folds
        tabs.open = if (both) 1f else open
        line.open = if (both) 0f else open
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val room = MeasureSpec.getSize(widthMeasureSpec)
        val height = MeasureSpec.getSize(heightMeasureSpec)
        shape = footRow(room, tabs.wanted(), side = height, gap = ui.dp(GAP), least = ui.dp(LEAST), most = ui.dp(MOST), asks = asks)
        val tall = MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)
        tabs.measure(MeasureSpec.makeMeasureSpec(shape.tabs, MeasureSpec.EXACTLY), tall)
        line.measure(MeasureSpec.makeMeasureSpec(shape.line, MeasureSpec.EXACTLY), tall)
        setMeasuredDimension(room, height)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val start = (width - shape.width) / 2
        tabs.layout(start, 0, start + shape.tabs, height)
        line.layout(start + shape.width - shape.line, 0, start + shape.width, height)
        pose()
    }

    private companion object {
        /** Between the tabs and the line. */
        const val GAP = 8
        /** The narrowest and the widest the line is beside open tabs. */
        const val LEAST = 260
        const val MOST = 440
    }
}
