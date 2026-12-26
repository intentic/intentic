package dev.intentic.app.newagent

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.EditText
import dev.intentic.app.R
import dev.intentic.app.shell.Dock
import dev.intentic.app.shell.Seed
import dev.intentic.app.ui.Settle
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.between
import dev.intentic.app.ui.part
import kotlin.math.roundToInt

/**
 * The New agent sheet growing out of the dock's line, and going back into it. The [card] is laid out once, whole, where
 * it ends: what grows is a ground drawn under it (this view, across the window) from the line's box to the card's, which
 * the card is cut to, its own ground clear meanwhile. The words and the press at the row's end travel from where the
 * line had them ([Seed]); [rest], what the line has none of, comes up into its place one after another. All of it is
 * where things are drawn and how strongly, so no frame lays anything out, and the keyboard may lift the card meanwhile.
 */
@SuppressLint("ViewConstructor")
internal class Unroll(
    private val ui: Ui,
    private val card: ViewGroup,
    private val words: EditText,
    private val corner: View,
    private val rest: () -> List<View>,
) : View(ui.context) {
    private val ground = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.overlay) }
    private val box = RectF()
    private val cut = Rect()
    private var radius = 0f
    private val here = IntArray(2)
    private val there = IntArray(2)
    private val place = Rect()

    private var seed: Seed? = null
    private var late: List<View> = emptyList()
    private var lateAt = FloatArray(0)

    // How far the box is the card's, and how far on what comes with it is: one after the other both ways.
    private var grown = 1f
    private var clock = 1f
    // How much of it is seen over the line, which stays where it is under the sheet: one turns into the other in place.
    private var seen = 1f
    // How far down the card was pulled as it was let go, which it gives back on its way into the line.
    private var pulled = 0f

    /** Whether the sheet is on its way, out of the line or back into it. */
    var running = false
        private set
    private var going: Animator? = null

    private val outlined = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(cut, radius)
    }

    init {
        visibility = INVISIBLE
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Out of [from]: the line, or the circle it is while the tabs have its row. */
    fun open(from: Seed) {
        start(from)
        pulled = 0f
        grown = 0f
        clock = 0f
        seen = 0f
        pose()
        go(Settle.MS, onEnd = ::over) { at ->
            clock = at
            grown = Settle.getInterpolation(at)
            seen = part(at, 0f, OVER)
        }
    }

    /** Back into [to], from wherever the sheet stands, then [done]. */
    fun close(to: Seed, done: () -> Unit) {
        val wide = if (running) grown.coerceAtMost(1f) else 1f
        val on = if (running) clock else 1f
        start(to)
        pulled = card.translationY
        go(CLOSE_MS, onEnd = { over().also { done() } }) { at ->
            clock = on * (1f - part(at, 0f, LEFT))
            grown = wide * (1f - BACK.getInterpolation(part(at, 0f, 1f - UNDER)))
            seen = 1f - part(at, 1f - UNDER, 1f)
        }
    }

    /** Where it stands now, for good: the card whole again. */
    fun stop() {
        going?.cancel()
        if (running) over()
    }

    /** The card moved under the box: the keyboard lifted it, or let it down. */
    fun moved() {
        if (running) pose()
    }

    private fun start(with: Seed) {
        going?.cancel()
        for (each in late) settle(each)
        seed = with
        late = rest()
        lateAt = FloatArray(late.size)
        running = true
        visibility = VISIBLE
        card.background.alpha = 0
        card.outlineProvider = outlined
        card.clipToOutline = true
    }

    private fun go(ms: Long, onEnd: () -> Unit, step: (Float) -> Unit) {
        going = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = ms
            interpolator = LINEAR
            addUpdateListener {
                step(it.animatedValue as Float)
                pose()
            }
            addListener(object : AnimatorListenerAdapter() {
                private var cancelled = false

                override fun onAnimationCancel(animation: Animator) {
                    cancelled = true
                }

                override fun onAnimationEnd(animation: Animator) {
                    if (!cancelled) onEnd()
                }
            })
            start()
        }
    }

    private fun over() {
        running = false
        going = null
        visibility = INVISIBLE
        card.clipToOutline = false
        card.outlineProvider = ViewOutlineProvider.BACKGROUND
        card.background.alpha = 255
        card.alpha = 1f
        card.translationY = 0f
        for (each in late) settle(each)
        settle(words)
        settle(corner)
        late = emptyList()
    }

    private fun settle(view: View) {
        view.translationX = 0f
        view.translationY = 0f
        view.scaleX = 1f
        view.scaleY = 1f
        view.alpha = 1f
    }

    private fun pose() {
        val from = seed ?: return
        card.translationY = pulled * grown
        getLocationOnScreen(here)
        card.getLocationOnScreen(there)
        val x = (there[0] - here[0]).toFloat()
        val y = (there[1] - here[1]).toFloat()
        val left = (from.box.left - here[0]).toFloat()
        val top = (from.box.top - here[1]).toFloat()
        val right = (from.box.right - here[0]).toFloat()
        val bottom = (from.box.bottom - here[1]).toFloat()
        radius = between(ui.px(Dock.HEIGHT / 2f), ui.px(Ui.SHEET_RADIUS), grown)
        // Past the window's foot by its corners' height, so the sheet it ends as is square there.
        box.set(
            between(left, x, grown),
            between(top, y, grown),
            between(right, x + card.width, grown),
            between(bottom, y + card.height + ui.px(Ui.SHEET_RADIUS), grown),
        )
        cut.set((box.left - x).roundToInt(), (box.top - y).roundToInt(), (box.right - x).roundToInt(), (box.bottom - y).roundToInt())
        card.invalidateOutline()

        card.alpha = seen
        alpha = seen
        invalidate()

        val back = 1f - grown
        val middle = (top + bottom) / 2f - y
        at(words)
        val wordsAt = from.words
        if (wordsAt != null) {
            // By where their first letter stands, at the size the line writes in, so one is read through the other as they turn.
            words.pivotX = words.compoundPaddingLeft.toFloat()
            words.pivotY = (words.baseline - words.scrollY).toFloat()
            words.scaleX = between(from.size, 1f, grown)
            words.scaleY = words.scaleX
            words.translationX = (wordsAt - here[0] - x - (place.left + words.pivotX)) * back
            words.translationY = (from.baseline - here[1] - y - (place.top + words.pivotY)) * back
        } else {
            words.alpha = part(clock, 0.1f, 0.5f)
        }
        at(corner)
        corner.translationX = (right - (bottom - top) / 2f - x - (place.left + place.right + corner.paddingLeft - corner.paddingRight) / 2f) * back
        corner.translationY = (middle - (place.top + place.bottom + corner.paddingTop - corner.paddingBottom) / 2f) * back
        for ((index, each) in late.withIndex()) {
            lateAt[index] = part(clock, WAIT + index * APART, WAIT + index * APART + COMES)
            each.alpha = lateAt[index]
            each.translationY = ui.px(RISE) * (1f - SLOWING.getInterpolation(lateAt[index]))
        }
    }

    // Where [view] stands in the card, as it is laid out.
    private fun at(view: View) {
        place.set(0, 0, view.width, view.height)
        card.offsetDescendantRectToMyCoords(view, place)
    }

    override fun onDraw(canvas: Canvas) = canvas.drawRoundRect(box, radius, radius, ground)

    override fun hasOverlappingRendering(): Boolean = false

    private companion object {
        const val CLOSE_MS = 300L
        /** How long the line takes to turn into the sheet as it goes, and the sheet, once back in its place, into the line: shares of the whole. */
        const val OVER = 0.06f
        const val UNDER = 0.18f
        /** The rest: when its first is on its way, how long after the one before each follows, and how long it takes, as shares of the whole. */
        const val WAIT = 0.12f
        const val APART = 0.06f
        const val COMES = 0.42f
        const val RISE = 16f
        /** Going back, when the last of them is gone. */
        const val LEFT = 0.5f
        val LINEAR = LinearInterpolator()
        val SLOWING = DecelerateInterpolator(1.6f)
        val BACK = PathInterpolator(0.3f, 0f, 0.15f, 1f)
    }
}
