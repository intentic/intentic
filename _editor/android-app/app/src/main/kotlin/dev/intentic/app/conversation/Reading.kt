package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.R
import dev.intentic.app.ui.Plate
import dev.intentic.app.ui.RoomLight
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Ui
import kotlin.math.max
import kotlin.math.min

/**
 * The conversation's chrome over its rows while they are read (the approved mock's Reading phone). The [header], a bar
 * [ChatHeader.HEIGHT] tall, lies over the list, which is padded under it once and never again: it moves away by
 * translation as the list scrolls toward newer rows, and comes back on any scroll toward older ones, at the very top,
 * and whenever the list follows its bottom. Under it the prompt of the turn being read is pinned ([PinnedPrompt]),
 * moving with it. Over the dock, "↓ 3 new" while the list is away from its bottom ("↓" when nothing came since), which
 * goes back there and follows again. Nothing here lays anything out while the list scrolls.
 */
class Reading(private val ui: Ui, private val transcript: TranscriptList, private val header: View) : TranscriptList.Reader {
    private val context = ui.context
    // A press on the pin goes to its prompt, with the bar back over it.
    private val pin = PinnedPrompt(ui) { start ->
        transcript.reveal(start)
        reveal()
    }.apply { visibility = View.INVISIBLE }
    // The header and the pin under it, moved as one.
    private val slide = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        addView(header, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.dp(ChatHeader.HEIGHT)))
        addView(pin, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    // The ground under the status bar, over whatever slides beneath it.
    private val cover = View(context).apply {
        background = GroundSlice(ui, this)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val fresh = Pill(
        ui,
        Plate(
            corners = FloatArray(4) { ui.px(FRESH_RADIUS) },
            colors = intArrayOf(ui.color(R.color.overlay)),
            edge = ui.color(R.color.line),
            hair = ui.px(1f),
            shadow = Shadow.of(context, Lift.RAISED, FRESH_RADIUS, ui.night),
        ),
        FRESH_RADIUS,
        plate = 30,
        side = 12,
        glyph = ui.icon(R.drawable.ic_arrow_down, R.color.content),
        glyphSize = 13,
        gap = 5,
    ).apply {
        alpha = 0f
        visibility = View.INVISIBLE
        setOnClickListener { transcript.toBottom() }
    }
    private var revealing = false
    private var freshShown = false
    // The row last found at the top edge, and the prompt its turn starts with.
    private var edgeRow = RecyclerView.NO_POSITION
    private var edgeStart = -1

    init {
        // The bar takes the presses that land on it, rather than the rows under it.
        header.isClickable = true
        transcript.reader = this
        // The rows are laid out before the bar over them: whose turn is at its foot is known once it is in its place too.
        slide.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom -> if (top != oldTop || bottom != oldBottom) pinned() }
    }

    /** Puts the chrome over [body], the frame the list fills, and pads the list under the bar once the insets are known. */
    fun lay(body: FrameLayout) {
        body.addView(slide, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))
        body.addView(cover, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, Gravity.TOP))
        body.addView(fresh, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = ui.dp(2)
        })
        val list = transcript.view
        list.clipToPadding = false
        // The bar lies over the rows, yet is read and reached first: TalkBack goes to the rows after it, and a keyboard's
        // first focus is its back, not the whole list.
        slide.id = View.generateViewId()
        slide.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        list.accessibilityTraversalAfter = slide.id
        ViewCompat.setOnApplyWindowInsetsListener(body) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val bar = ui.dp(ChatHeader.HEIGHT)
            (slide.layoutParams as FrameLayout.LayoutParams).let { if (it.topMargin != bars.top) it.topMargin = bars.top }
            (cover.layoutParams as FrameLayout.LayoutParams).let { if (it.height != bars.top) it.height = bars.top }
            header.setPadding(ui.dp(2) + bars.left, 0, ui.dp(2) + bars.right, 0)
            // A phone on its side has its cutout and its buttons beside the rows: they stand clear of both.
            (list.layoutParams as ViewGroup.MarginLayoutParams).let { it.leftMargin = bars.left; it.rightMargin = bars.right }
            pin.clear(bars.left, bars.right)
            // The one padding the list has under the bar; scrolling never changes it.
            if (list.paddingTop != bars.top + bar) list.setPadding(0, bars.top + bar, 0, 0)
            body.requestLayout()
            insets
        }
    }

    /** A keyboard leaves the rows a few lines: the bar and the pin give theirs up until it goes. */
    fun low(on: Boolean) {
        slide.visibility = if (on) View.INVISIBLE else View.VISIBLE
    }

    override fun scrolled(dy: Int) {
        val list = transcript.view
        val hide = header.height
        when {
            transcript.following || !list.canScrollVertically(-1) -> reveal()
            dy > 0 && !revealing -> slide.translationY = max(-hide.toFloat(), slide.translationY - dy)
            dy > 0 -> {
                slide.animate().cancel()
                revealing = false
                slide.translationY = max(-hide.toFloat(), slide.translationY - dy)
            }
            dy < 0 -> reveal()
        }
        pinned()
    }

    override fun moved() {
        val away = !transcript.following
        if (away) {
            val count = transcript.fresh
            fresh.say(if (count > 0) listOf(context.resources.getQuantityString(R.plurals.chat_transcript_view_new_below, count, count.toString()) to ui.color(R.color.content)) else emptyList())
            fresh.contentDescription = context.getString(R.string.chat_transcript_view_to_newest)
        }
        if (away == freshShown) return
        freshShown = away
        fresh.animate().cancel()
        if (away) {
            fresh.visibility = View.VISIBLE
            fresh.translationY = ui.px(8f)
            fresh.animate().alpha(1f).translationY(0f).setDuration(FADE_MS).withEndAction(null).start()
        } else {
            fresh.animate().alpha(0f).translationY(ui.px(8f)).setDuration(FADE_MS).withEndAction { fresh.visibility = View.INVISIBLE }.start()
        }
    }

    override fun changed() {
        edgeRow = RecyclerView.NO_POSITION
        pinned()
    }

    // The bar back where it rests, sliding (a translation the RenderThread draws).
    private fun reveal() {
        if (slide.translationY == 0f || revealing) return
        revealing = true
        slide.animate().translationY(0f).setDuration(REVEAL_MS).withEndAction {
            revealing = false
            pinned()
        }.start()
    }

    // The prompt of the turn whose row is at the bar's foot, pinned while that prompt is scrolled up under the bar.
    private fun pinned() {
        val list = transcript.view
        val edge = slide.top + slide.translationY + header.height
        var at = RecyclerView.NO_POSITION
        var top = 0
        var nearest = Int.MAX_VALUE
        for (index in 0 until list.childCount) {
            val child = list.getChildAt(index)
            if (child.bottom > edge && child.top < nearest) {
                nearest = child.top
                at = list.getChildAdapterPosition(child)
                top = child.top
            }
        }
        if (at == RecyclerView.NO_POSITION) return show(-1)
        if (at != edgeRow) {
            edgeRow = at
            edgeStart = transcript.turnStart(at)
        }
        val start = edgeStart
        show(if (start >= 0 && (start < at || top < edge - ui.dp(2))) start else -1)
    }

    private fun show(start: Int) {
        if (start < 0) {
            if (pin.visibility == View.VISIBLE) pin.visibility = View.INVISIBLE
            return
        }
        if (pin.prompt != start) pin.show(start, transcript.promptText(start))
        if (pin.visibility != View.VISIBLE) pin.visibility = View.VISIBLE
    }

    private companion object {
        const val FRESH_RADIUS = 15f
        const val REVEAL_MS = 160L
        const val FADE_MS = 140L
    }
}

/**
 * The prompt of the turn being read, pinned under the bar: one line in its bubble with a chevron (the mock's `.pinned`,
 * the web's `chat-prompt-pinned`). A press opens it whole when the line cut it short, and otherwise (or once open)
 * scrolls to it. Drawn on its canvas at a fixed height while shut, so a new turn's prompt only repaints it.
 */
@SuppressLint("ViewConstructor")
class PinnedPrompt(private val ui: Ui, private val pressed: (start: Int) -> Unit) : View(ui.context) {
    private val paint: TextPaint = ui.paint(Ui.Type.BODY, ui.color(R.color.content))
    private val bubble = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.bubble) }
    private val drop = Paint()
    private val chevronDown = ui.icon(R.drawable.ic_chevron_down, R.color.muted)
    private val chevronUp = ui.icon(R.drawable.ic_chevron_up, R.color.muted)
    private val box = RectF()
    private val shaped = RectF()
    private val shape = Path()
    private val ground = GroundSlice(ui, this)
    private val lineHeight = (ui.sp(Ui.Type.BODY.sp) * BUBBLE_LINE).toInt()
    private var text = ""
    private var line: CharSequence = ""
    private var whole: StaticLayout? = null
    private var cut = false
    private var open = false
    private var lines = OPEN_LINES

    /** The row of the prompt shown; -1 before one is. */
    var prompt = -1
        private set

    init {
        isClickable = true
        isFocusable = true
        setOnClickListener { press() }
        contentDescription = ""
    }

    fun show(start: Int, words: String) {
        prompt = start
        text = words.trim()
        contentDescription = text
        val reopen = open
        open = false
        line = ""
        whole = null
        if (reopen) requestLayout()
        invalidate()
    }

    /** Keeps the bubble clear of what lies over the screen's sides, its ground still running from edge to edge. */
    fun clear(left: Int, right: Int) {
        if (paddingLeft == left && paddingRight == right) return
        line = ""
        whole = null
        setPadding(left, 0, right, 0)
        invalidate()
    }

    private fun press() {
        if (prompt < 0) return
        if (!open && cut) {
            open = true
            requestLayout()
            invalidate()
            return
        }
        val was = open
        open = false
        if (was) requestLayout()
        pressed(prompt)
        invalidate()
    }

    private val side get() = ui.dp(SIDE)
    private val inner get() = inner(width)

    private fun inner(width: Int) = width - paddingLeft - paddingRight - 2 * side - 2 * ui.dp(PAD_X)

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        // Opened on a phone on its side it ends above the dock, on a whole line, rather than running on under it.
        val spare = MeasureSpec.getSize(heightMeasureSpec) - ui.dp(TOP) - 2 * ui.dp(PAD_Y) - ui.dp(BOTTOM) - ui.dp(DROP)
        val room = if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED) OPEN_LINES else (spare / lineHeight).coerceIn(1, OPEN_LINES)
        if (room != lines) {
            lines = room
            whole = null
        }
        val body = if (open) layout(inner(width) - ui.dp(CHEVRON + GAP)).height else lineHeight
        setMeasuredDimension(width, ui.dp(TOP) + 2 * ui.dp(PAD_Y) + body + ui.dp(BOTTOM) + ui.dp(DROP))
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        val foot = (h - ui.dp(DROP)).toFloat()
        val shade = ColorUtils.setAlphaComponent(0, DROP_ALPHA)
        drop.shader = LinearGradient(0f, foot, 0f, h.toFloat(), intArrayOf(shade, ColorUtils.setAlphaComponent(0, DROP_ALPHA / 3), 0), floatArrayOf(0f, 0.35f, 1f), Shader.TileMode.CLAMP)
        line = ""
        whole = null
    }

    private fun layout(width: Int): StaticLayout {
        whole?.takeIf { it.width == width.coerceAtLeast(1) }?.let { return it }
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, width.coerceAtLeast(1))
            .setLineSpacing(0f, BUBBLE_LINE * paint.textSize / (paint.fontMetrics.descent - paint.fontMetrics.ascent))
            .setIncludePad(false)
            .setMaxLines(lines)
            .setEllipsize(TextUtils.TruncateAt.END)
            .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
            .build()
            .also { whole = it }
    }

    override fun onDraw(canvas: Canvas) {
        val foot = height - ui.dp(DROP)
        ground.setBounds(0, 0, width, foot)
        ground.draw(canvas)
        canvas.drawRect(0f, foot.toFloat(), width.toFloat(), height.toFloat(), drop)
        if (prompt < 0) return
        val top = ui.dp(TOP).toFloat()
        box.set((paddingLeft + side).toFloat(), top, (width - paddingRight - side).toFloat(), (foot - ui.dp(BOTTOM)).toFloat())
        if (shaped != box) {
            // The rows' bubble (`19.8px 6.6px 19.8px 19.8px`, tight at the top corner toward the reader's edge), its
            // corners shrunk together as CSS does where the two round ones on a side would not fit its height.
            shaped.set(box)
            val fit = min(1f, box.height() / (2 * ui.px(RowView.BUBBLE_RADIUS)))
            val round = ui.px(RowView.BUBBLE_RADIUS) * fit
            val tight = ui.px(RowView.BUBBLE_TIGHT) * fit
            val (start, end) = if (layoutDirection == LAYOUT_DIRECTION_RTL) tight to round else round to tight
            shape.reset()
            shape.addRoundRect(box, floatArrayOf(start, start, end, end, round, round, round, round), Path.Direction.CW)
        }
        canvas.drawPath(shape, bubble)
        val chevron = ui.dp(CHEVRON)
        val x = box.left + ui.dp(PAD_X)
        if (open) {
            val words = layout(inner - ui.dp(CHEVRON + GAP))
            canvas.save()
            canvas.translate(x, box.top + ui.dp(PAD_Y))
            words.draw(canvas)
            canvas.restore()
            val cx = (box.right - ui.dp(PAD_X) - chevron).toInt()
            val cy = (box.top + ui.dp(PAD_Y) + (lineHeight - chevron) / 2f).toInt()
            chevronUp.setBounds(cx, cy, cx + chevron, cy + chevron)
            chevronUp.draw(canvas)
            return
        }
        if (line.isEmpty() && text.isNotEmpty()) {
            val flat = text.replace('\n', ' ')
            line = TextUtils.ellipsize(flat, paint, (inner - chevron - ui.dp(GAP)).toFloat(), TextUtils.TruncateAt.END)
            cut = line.length < flat.length || text.contains('\n')
        }
        val baseline = box.centerY() - (paint.descent() + paint.ascent()) / 2f
        canvas.drawText(line, 0, line.length, x, baseline, paint)
        val cx = (x + paint.measureText(line, 0, line.length) + ui.dp(GAP)).toInt()
        val cy = (box.centerY() - chevron / 2f).toInt()
        chevronDown.setBounds(cx, cy, cx + chevron, cy + chevron)
        chevronDown.draw(canvas)
    }

    private companion object {
        /** The mock's `.pinned`: 6 above the bubble, 8 below, 12 to either side, and a soft drop under it all. */
        const val TOP = 6
        const val BOTTOM = 8
        const val SIDE = 12
        const val DROP = 6
        const val DROP_ALPHA = 0x26
        /** Inside the bubble (`.bubble`: 9 by 14), its line 1.55 of the size. */
        const val PAD_X = 14
        const val PAD_Y = 9
        const val BUBBLE_LINE = 1.55f
        const val CHEVRON = 13
        const val GAP = 6
        const val OPEN_LINES = 8
    }
}

/**
 * The window's own ground under a strip that covers the rows (the status bar's, the pinned prompt's): by day the plain
 * canvas, by night Sanctum's room light, drawn where the window has it, so the strip has no seam with the ground around.
 */
class GroundSlice(ui: Ui, private val view: View) : Drawable() {
    private val light: Drawable = if (ui.night) RoomLight(ui.context, ui.color(R.color.canvas), ui.color(R.color.room_light), ui.color(R.color.room_light_far))
    else ColorDrawable(ui.color(R.color.canvas))
    private val night = ui.night
    private val at = IntArray(2)
    private val window = ui.context.resources.displayMetrics

    override fun draw(canvas: Canvas) {
        if (!night) {
            light.bounds = bounds
            light.draw(canvas)
            return
        }
        view.getLocationInWindow(at)
        canvas.save()
        canvas.clipRect(bounds)
        canvas.translate(-at[0].toFloat(), -at[1].toFloat())
        light.setBounds(0, 0, max(window.widthPixels, at[0] + bounds.right), max(window.heightPixels, at[1] + bounds.bottom))
        light.draw(canvas)
        canvas.restore()
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.OPAQUE", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = PixelFormat.OPAQUE
}
