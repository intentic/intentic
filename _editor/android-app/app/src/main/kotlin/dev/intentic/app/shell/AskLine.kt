package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Rect
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageView
import dev.intentic.app.R
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.between
import dev.intentic.app.ui.part

/**
 * What the New agent sheet grows out of and goes back into: where it stands on the screen, px, where its words begin (null
 * where it shows none) and the baseline they stand on, and their size as a share of the composer's.
 */
data class Seed(val box: Rect, val words: Int?, val baseline: Int, val size: Float)

/**
 * The composer at rest: one line at the foot of the board that asks what a new agent should do, holding what was written
 * and not sent, and the mic. A press anywhere on its words is the New agent sheet, which grows out of it
 * ([dev.intentic.app.newagent.NewAgentSheet]); the mic starts it by voice. While the tabs have the row it is a plus alone,
 * a circle at the row's end ([open], 0 for the line and 1 for the circle), on every screen the dock stands under.
 */
@SuppressLint("ViewConstructor")
internal class AskLine(private val ui: Ui, private val glass: Glass, private val write: () -> Unit, private val dictate: () -> Unit) : ViewGroup(ui.context) {
    private var said = Vocabulary.DEVELOPER
    private var hint = context.getString(said.newAgentAsk)
    private var name = context.getString(said.newAgent)
    private val words = ui.text("", Ui.Type.COMPOSER, R.color.subtle).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        gravity = Gravity.CENTER_VERTICAL
        setPadding(ui.dp(INSET), 0, ui.dp(WORDS_GAP), 0)
        background = ui.press(null, Dock.HEIGHT / 2f)
        press { write() }
    }
    private val mic = glyph(R.drawable.ic_mic, R.color.muted).apply {
        contentDescription = context.getString(R.string.chat_composer_voice_dictate)
        press { dictate() }
    }
    private val plus = glyph(R.drawable.ic_add, R.color.link).apply {
        contentDescription = name
        press { write() }
    }

    private var unsent = ""
    private var worn = Ui.Type.COMPOSER

    /** How far it is the circle rather than the line. */
    var open = 0f
        set(value) {
            if (field == value) return
            field = value
            pose()
        }

    init {
        setWillNotDraw(false)
        clipChildren = false
        for (each in listOf(words, mic, plus)) addView(each)
        said("")
        pose()
    }

    private fun glyph(drawable: Int, ink: Int) = ImageView(context).apply {
        setImageDrawable(ui.icon(drawable, ink))
        scaleType = ImageView.ScaleType.CENTER
        background = ui.press(null, PRESS / 2f, insetX = (Dock.HEIGHT - PRESS) / 2, insetY = (Dock.HEIGHT - PRESS) / 2)
    }

    private fun View.press(act: () -> Unit) {
        isClickable = true
        isFocusable = true
        setOnClickListener { act() }
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Button::class.java.name
            }
        }
    }

    /** What waits in the composer, unsent: read here in the reader's own words, or the question when there is nothing. */
    fun said(unsent: String) {
        val line = unsent.trim().replace(BREAKS, " ")
        if (line == this.unsent && words.contentDescription != null) return
        this.unsent = line
        reads()
    }

    /** Asks for a new agent, or in the plain words of a hands-off sandbox for a new conversation. */
    fun speaks(words: Vocabulary) {
        if (words == said) return
        said = words
        hint = context.getString(words.newAgentAsk)
        name = context.getString(words.newAgent)
        plus.contentDescription = name
        reads()
    }

    private fun reads() {
        words.contentDescription = "$name, ${unsent.ifEmpty { hint }}"
        words.setTextColor(ui.color(if (unsent.isEmpty()) R.color.subtle else R.color.content))
        fit(words.width)
    }

    // What was written keeps the composer's size and is cut where the line ends. The question is asked whole, as large as
    // [room] takes it; where none does (a narrow phone, a longer language, large type) the line says what it makes.
    private fun fit(room: Int) {
        val holds = SIZES.firstOrNull { ui.paint(it, 0).measureText(hint) <= room - words.paddingLeft - words.paddingRight }
        val shown = unsent.ifEmpty { if (holds == null && room > 0) name else hint }
        val type = if (unsent.isEmpty()) holds ?: SIZES[1] else Ui.Type.COMPOSER
        if (type != worn) {
            worn = type
            ui.style(words, type)
        }
        if (words.text.toString() != shown) words.text = shown
    }

    /** Where it is drawn, from its left edge to its right (its laid-out box is the line's, whatever it shows). */
    private val from: Float get() = between(0f, (width - height).toFloat(), open)

    /** The [Seed] a sheet grows out of: the line with its words, or the circle. */
    fun seed(): Seed {
        val at = IntArray(2).also(::getLocationOnScreen)
        val left = at[0] + from.toInt()
        val box = Rect(left, at[1], at[0] + width, at[1] + height)
        return Seed(box, (left + ui.dp(INSET)).takeIf { open < 0.5f }, at[1] + words.baseline, worn.sp / Ui.Type.COMPOSER.sp)
    }

    private fun pose() {
        words.translationX = from
        words.alpha = 1f - part(open, 0f, 0.4f)
        mic.alpha = 1f - part(open, 0.1f, 0.6f)
        val turned = part(open, 0.4f, 1f)
        plus.alpha = turned
        plus.rotation = between(-QUARTER, 0f, turned)
        plus.scaleX = between(0.6f, 1f, turned)
        plus.scaleY = plus.scaleX
        val line = if (open < 1f) VISIBLE else INVISIBLE
        words.visibility = line
        mic.visibility = line
        plus.visibility = if (open > 0f) VISIBLE else INVISIBLE
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        val height = MeasureSpec.getSize(heightMeasureSpec)
        val tall = MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)
        val room = (width - height).coerceAtLeast(0)
        fit(room)
        words.measure(MeasureSpec.makeMeasureSpec(room, MeasureSpec.EXACTLY), tall)
        mic.measure(tall, tall)
        plus.measure(tall, tall)
        setMeasuredDimension(width, height)
    }

    // The mic and the plus share the row's end: one turns into the other in its place.
    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        words.layout(0, 0, words.measuredWidth, height)
        mic.layout(width - height, 0, width, height)
        plus.layout(width - height, 0, width, height)
        pose()
    }

    override fun onDraw(canvas: Canvas) = glass.draw(canvas, this, from, width.toFloat())

    override fun dispatchDraw(canvas: Canvas) {
        if (open == 0f || open == 1f) return super.dispatchDraw(canvas)
        canvas.save()
        glass.clip(canvas, this, from, width.toFloat())
        super.dispatchDraw(canvas)
        canvas.restore()
    }

    private companion object {
        /** Before its words, and between them and the mic. */
        const val INSET = 20
        const val WORDS_GAP = 2
        /** The round a press lights about the mic or the plus. */
        const val PRESS = 46
        const val QUARTER = 90f
        /** The sizes the question is asked in, largest first. */
        val SIZES = listOf(Ui.Type.COMPOSER, Ui.Type.LEAD, Ui.Type.BODY)
        val BREAKS = Regex("\\s*\\n+\\s*")
    }
}
