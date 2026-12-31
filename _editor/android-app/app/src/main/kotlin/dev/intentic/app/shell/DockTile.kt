package dev.intentic.app.shell

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.graphics.drawable.RippleDrawable
import android.text.TextPaint
import android.text.TextUtils
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.core.graphics.ColorUtils
import dev.intentic.app.R
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.between
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The type of the dock, whose height is fixed: a size as the reader's text size has it ([scaled], from sp), but at most
 * [most] times the size it is drawn for ([plain], from dp), as a tab bar's is.
 */
internal fun dockType(scaled: Float, plain: Float, most: Float): Float = min(scaled, plain * most)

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
 * One tile: its glyph over its name, lit while picked (the ink from muted to the link's, the glyph's shapes filling,
 * the name a weight heavier), its [badge] at the glyph's upper right, and a turning mark at the glyph's foot while something runs. Glyph, name
 * and count are drawn here, so a new count is one invalidate; the mark is its own view, shown or hidden without a layout
 * and turned by its rotation, which redraws nothing but the window. A press sinks the tile a little and lets it spring
 * back, under a round ripple about the glyph that leaves nothing behind.
 */
@SuppressLint("ViewConstructor")
internal class TileView(private val ui: Ui, private val tab: Tab) : FrameLayout(ui.context) {
    private var label = context.getString(tab.label(Vocabulary.DEVELOPER))
    private val outline: Drawable = ui.icon(tab.glyph, R.color.muted)
    private val filled: Drawable = ui.icon(tab.picked, R.color.link)
    private val rest = ui.color(R.color.muted)
    private val lead = ui.color(R.color.link)
    private val restFace = ui.face(R.font.public_sans, ui.weight(500))
    private val pickedFace = ui.face(R.font.public_sans, ui.weight(600))
    private val name = TextPaint(ui.paint(Ui.Type(LABEL_SP, 500, 1f), rest)).apply {
        textAlign = Paint.Align.CENTER
        textSize = dockType(ui.sp(LABEL_SP), ui.px(LABEL_SP), MOST_SCALE)
    }
    private val base = name.textSize
    private var words: String = label
    private var shownName: CharSequence = label
    private var nameY = 0f
    private val badgeBox = RectF()
    private val badgeFill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val dotFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.badge) }
    private val badgeRing = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ColorUtils.compositeColors(ui.color(R.color.dock), ui.color(R.color.canvas))
        style = Paint.Style.STROKE
        strokeWidth = ui.px(3f)
    }
    private val badgeInk = ui.paint(BADGE_TYPE, ui.color(R.color.badge_content)).apply {
        textAlign = Paint.Align.CENTER
        textSize = dockType(ui.sp(BADGE_TYPE.sp), ui.px(BADGE_TYPE.sp), MOST_SCALE)
    }
    private var badgeText = ""
    private var badgeMark: Drawable? = null
    private val mark = ImageView(context).apply {
        setImageDrawable(context.getDrawable(R.drawable.spin_mark))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        visibility = INVISIBLE
    }

    var picked = false
        private set

    // How lit the tile is, 0 to 1: its ink and its glyph's fill follow, faded over [FADE_MS] as it is picked or left.
    private var lit = 0f
        set(value) {
            if (field == value) return
            field = value
            val ink = ColorUtils.blendARGB(rest, lead, value)
            outline.setTint(ink)
            name.color = ink
            name.typeface = if (value >= 0.5f) pickedFace else restFace
            filled.alpha = (value * 255).roundToInt()
            invalidate()
        }
    private val fade = ValueAnimator().apply {
        duration = FADE_MS
        addUpdateListener { lit = it.animatedValue as Float }
    }

    /** Picked or not, faded there unless [animate] is false (the dock's first pick). */
    fun pick(on: Boolean, animate: Boolean) {
        if (on == picked) return
        picked = on
        isSelected = on
        describe()
        fade.cancel()
        val to = if (on) 1f else 0f
        if (!animate) {
            lit = to
            return
        }
        fade.setFloatValues(lit, to)
        fade.start()
    }

    var badge = TileBadge()
        set(value) {
            if (field == value) return
            field = value
            badgeText = if (value.count <= 0) "" else badgeFigure(value.count)
            badgeFill.color = ui.color(value.plate)
            badgeInk.color = ui.color(value.ink)
            badgeMark = value.glyph?.takeIf { value.count <= 0 }?.let { SectionGlyph(it, ui.color(if (value.bare) value.plate else value.ink), if (value.bare) 2f else BADGE_STROKE) }
            describe()
            invalidate()
        }

    /** A count alone, on the resting plate. */
    var count: Int
        get() = badge.count
        set(value) {
            badge = TileBadge(value)
        }

    /** Something waits behind another tab, which this one says with a dot while it stands for them all ([folded]). */
    var others = false
        set(value) {
            if (field == value) return
            field = value
            describe()
            invalidate()
        }

    /** The one tile left of the folded tabs: a press opens them, and its own count is on the screen it is of. */
    var folded = false
        set(value) {
            if (field == value) return
            field = value
            describe()
            invalidate()
        }

    /** How far the folded tabs' circle has closed about this tile, 0 to 1: its name stands inside the circle then. */
    var gathered = 0f
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    var running = false
        set(value) {
            if (field == value) return
            field = value
            mark.visibility = if (value) VISIBLE else INVISIBLE
            turn()
            describe()
        }

    /** Its name in [words], measured with the others' as the dock next lays its tiles out. */
    fun speaks(words: Vocabulary) {
        val next = context.getString(tab.label(words))
        if (next == label) return
        label = next
        describe()
        requestLayout()
    }

    // Whether the tile is on screen: the dock shown, the window too.
    private var seen = false
    private var turning = false

    // A twelfth of a turn at a time, a turn a second: 12 frames a second where a smooth turn drew 60 to 67 for as long as
    // anything ran, which is most of a working day. The mark is 10 dp, where a step of 30 degrees reads as turning.
    private val step = object : Runnable {
        override fun run() {
            mark.rotation = (mark.rotation + STEP_DEGREES) % 360f
            postDelayed(this, STEP_MS)
        }
    }

    init {
        setWillNotDraw(false)
        isClickable = true
        isFocusable = true
        filled.alpha = 0
        // A press is a round ripple about the glyph, unbounded and gone once it ends: no plate stays behind a tile.
        foreground = RippleDrawable(ColorStateList.valueOf(ui.color(R.color.primary_tint)), null, null).apply {
            radius = ui.dp(RIPPLE)
        }
        addView(mark, LayoutParams(ui.dp(MARK), ui.dp(MARK)))
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Button::class.java.name
                info.isSelected = picked && !folded
            }
        }
        describe()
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
        foreground?.setBounds(0, 0, w, h)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = placeMark()

    // The turning mark at the glyph's lower right, over its corner.
    private fun placeMark() {
        val size = ui.dp(MARK)
        val glyph = outline.bounds
        val x = glyph.right - size / 2
        val y = glyph.bottom - size / 2 - ui.dp(1)
        mark.layout(x, y, x + size, y + size)
    }

    override fun onDraw(canvas: Canvas) {
        outline.draw(canvas)
        if (filled.alpha > 0) filled.draw(canvas)
        drawName(canvas)
        if (folded) return drawDot(canvas)
        badgeMark?.let { return drawMark(canvas, it) }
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

    // What has no size, where a count's pill would stand and as tall: its drawing on a disc, or as the disc.
    private fun drawMark(canvas: Canvas, mark: Drawable) {
        val glyph = outline.bounds
        val side = ui.px(BADGE_HEIGHT)
        val left = glyph.exactCenterX() + ui.px(3f)
        val top = glyph.top - ui.px(5f)
        badgeBox.set(left, top, left + side, top + side)
        canvas.drawOval(badgeBox, badgeRing)
        if (!badge.bare) canvas.drawOval(badgeBox, badgeFill)
        val inset = if (badge.bare) 0f else ui.px(BADGE_INSET)
        mark.setBounds((left + inset).roundToInt(), (top + inset).roundToInt(), (left + side - inset).roundToInt(), (top + side - inset).roundToInt())
        mark.draw(canvas)
    }

    // Smaller as the circle closes on it, where the name is wider than the circle is down there; whole in it, as a tile among
    // five on a narrow phone has less room than the circle does.
    private fun drawName(canvas: Canvas) {
        val shown = if (folded) words else shownName
        val wide = name.measureText(shown, 0, shown.length)
        val size = between(1f, (ui.px(CIRCLE_NAME) / wide).coerceAtMost(1f), gathered)
        canvas.save()
        canvas.scale(size, size, width / 2f, nameY)
        canvas.drawText(shown, 0, shown.length, width / 2f, nameY, name)
        canvas.restore()
    }

    // Where a count would stand, with no number: which tab it is of is read once they are open.
    private fun drawDot(canvas: Canvas) {
        if (!others) return
        val x = outline.bounds.exactCenterX() + ui.px(8f)
        val y = outline.bounds.top + ui.px(2f)
        val radius = ui.px(DOT / 2f)
        canvas.drawCircle(x, y, radius, badgeRing)
        canvas.drawCircle(x, y, radius, dotFill)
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
        val on = running && seen
        if (on == turning) return
        turning = on
        removeCallbacks(step)
        if (on) postDelayed(step, STEP_MS)
    }

    private fun describe() {
        if (folded) {
            contentDescription = context.getString(R.string.shell_mobile_rail_show_tabs)
            return
        }
        val parts = badge.says?.let { listOf(label, it) } ?: listOfNotNull(label, badgeText.takeIf { it.isNotEmpty() }, if (running) context.getString(R.string.shared_running) else null)
        contentDescription = parts.joinToString(", ")
    }

    private companion object {
        const val GLYPH = 22
        const val NAME_GAP = 4
        /** A name's size, and the most it and a count grow with the reader's text size. */
        const val LABEL_SP = 11f
        const val MOST_SCALE = 1.3f
        /** What a name leaves of its tile's width. */
        const val NAME_ROOM = 4
        /** The circle's width where the name stands in it, less a hair at either side. */
        const val CIRCLE_NAME = 46f
        const val BADGE_HEIGHT = 16f
        /** Round a mark on its disc, and the mark's strokes there, as heavy as a count's digits. */
        const val BADGE_INSET = 3f
        const val BADGE_STROKE = 3f
        const val DOT = 9f
        const val MARK = 10
        /** A press's ripple, round about the tile's middle. */
        const val RIPPLE = 30
        /** How long a tile takes to light as it is picked, and to go out as another is. */
        const val FADE_MS = 180L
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
