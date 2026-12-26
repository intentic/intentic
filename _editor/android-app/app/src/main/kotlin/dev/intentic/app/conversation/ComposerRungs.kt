package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import androidx.core.graphics.ColorUtils
import android.view.View
import dev.intentic.app.R
import dev.intentic.app.ui.Ui
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The composer's effort as rungs, the web's `EffortMeter` on a touch pointer: one bar per tier the model climbs, weakest
 * first, lit up to the tier in effect, each lit one a step deeper in the brand (`effortRungFill`), the rest unlit. The
 * ladder is ink inside one press, which opens the effort sheet. One view draws every bar. It is as wide as
 * [RESERVED] rungs whatever the model offers, so a change of model or effort only repaints it.
 */
@SuppressLint("ViewConstructor")
class ComposerRungs(private val ui: Ui, private val reach: Rect = Rect()) : View(ui.context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val bar = RectF()
    private val on = ui.color(R.color.effort_rung)
    private val off = ui.color(R.color.effort_rung_off)
    private val barWidth = ui.px(BAR_WIDTH)
    private val barHeight = ui.px(BAR_HEIGHT)
    private val gap = ui.px(GAP)
    private val radius = ui.px(RADIUS)
    private val side = ui.dp(SIDE)
    private var fills = IntArray(RESERVED)
    private var count = 0
    private var lit = -1

    init {
        background = ui.press(null, PRESS_RADIUS, reach)
    }

    /** The ladder's [rungs] and the one in effect, [at] from 0; -1 lights none. No rungs leaves the press empty and inert. */
    fun show(rungs: Int, at: Int) {
        if (rungs == count && at == lit) return
        val wider = max(rungs, RESERVED) != max(count, RESERVED)
        count = rungs
        lit = at
        if (fills.size < rungs) fills = IntArray(rungs)
        for (index in 0 until rungs) fills[index] = if (index <= at) ColorUtils.setAlphaComponent(on, litAlpha(index, rungs)) else off
        val pressable = rungs > 0
        isEnabled = pressable
        isFocusable = pressable
        importantForAccessibility = if (pressable) IMPORTANT_FOR_ACCESSIBILITY_YES else IMPORTANT_FOR_ACCESSIBILITY_NO
        if (wider) requestLayout()
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val shown = max(count, RESERVED)
        val width = 2 * side + (shown * barWidth + (shown - 1) * gap).roundToInt()
        setMeasuredDimension(reach.left + width + reach.right, reach.top + ui.dp(HEIGHT) + reach.bottom)
    }

    override fun onDraw(canvas: Canvas) {
        var x = (reach.left + side).toFloat()
        val y = reach.top + (height - reach.top - reach.bottom - barHeight) / 2f
        for (index in 0 until count) {
            bar.set(x, y, x + barWidth, y + barHeight)
            paint.color = fills[index]
            canvas.drawRoundRect(bar, radius, radius, paint)
            x += barWidth + gap
        }
    }

    /** The same ladder as ink in a row of the effort sheet, so a tier there reads as it does in the composer. */
    fun asInk(): ComposerRungs = apply {
        background = null
        isEnabled = false
        isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    companion object {
        /** The rungs the press is sized for: Claude's ladder, the longest a sign-in climbs. */
        const val RESERVED = 5
        /** The mock's `.rungs`: 6 by 17 bars, 3 apart and 3 round, 6 in from either side of a 42 high press. */
        private const val BAR_WIDTH = 6f
        private const val BAR_HEIGHT = 17f
        private const val GAP = 3f
        private const val RADIUS = 3f
        const val SIDE = 6
        private const val HEIGHT = 42
        private const val PRESS_RADIUS = 13f

        /** A lit rung's alpha: the brand at half for the weakest, 95% for the strongest (`effortRungFill`). */
        fun litAlpha(index: Int, rungs: Int): Int = ((0.5f + index.toFloat() / max(1, rungs - 1) * 0.45f) * 255).roundToInt()

        /** The effort tiers in their order, weakest first (`EFFORT_TIERS`). */
        private val TIERS = listOf("minimal", "low", "medium", "high", "xhigh", "max", "ultra")

        /**
         * Where [effort] sits on [ladder], clamped as the web clamps a pick the model does not offer (`clampEffort`): the
         * strongest tier at or below it, else the weakest. -1 for no effort, or no ladder.
         */
        fun rung(ladder: List<String>, effort: String?): Int {
            if (effort.isNullOrEmpty() || ladder.isEmpty()) return -1
            ladder.indexOf(effort).takeIf { it >= 0 }?.let { return it }
            val wanted = TIERS.indexOf(effort)
            val ranked = ladder.sortedBy { TIERS.indexOf(it) }
            val clamped = ranked.lastOrNull { TIERS.indexOf(it) <= wanted } ?: ranked.first()
            return ladder.indexOf(clamped)
        }
    }
}
