package dev.intentic.app.usage

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Paint
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import androidx.annotation.ColorRes
import dev.intentic.app.R
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.ui.Ui

/** What is left of a limit as a bar, full while nothing is spent: green, then amber, then red as it drains; an empty one is a red track. */
@SuppressLint("ViewConstructor")
class AllowanceBar(private val ui: Ui) : View(ui.context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var left = 0f
    private var ink = R.color.success

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(THICK))
    }

    fun show(limit: PlanLimit) {
        left = (Allowances.left(limit) / 100).toFloat()
        ink = inkOf(limit)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val round = height / 2f
        paint.color = ui.color(if (left == 0f) R.color.danger_tint else R.color.effort_rung_off)
        canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), round, round, paint)
        if (left == 0f) return
        paint.color = ui.color(ink)
        // Never shorter than it is thick: the last of a limit is still something left.
        val fill = (width * left).coerceAtLeast(height.toFloat())
        val from = if (layoutDirection == LAYOUT_DIRECTION_RTL) width - fill else 0f
        canvas.drawRoundRect(from, 0f, from + fill, height.toFloat(), round, round, paint)
    }

    companion object {
        const val THICK = 4

        @ColorRes
        fun inkOf(limit: PlanLimit): Int =
            when (Allowances.level(limit)) {
                Level.PLENTY -> R.color.success
                Level.LOW -> R.color.warning
                Level.EMPTY -> R.color.danger
            }
    }
}

/** One limit in a gauge's width: its name and what is left on a line, over its bar. */
@SuppressLint("ViewConstructor")
class AllowanceLane(private val ui: Ui, private val words: AllowanceWords, private val ground: Boolean) : LinearLayout(ui.context) {
    private val name = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val figure = ui.text("", FIGURE).apply {
        maxLines = 1
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(BETWEEN) }
    }
    private val bar = AllowanceBar(ui)

    init {
        orientation = VERTICAL
        addView(ui.row(name, figure).apply { gravity = Gravity.CENTER_VERTICAL })
        addView(bar.apply { (layoutParams as LayoutParams).topMargin = ui.dp(2) })
    }

    fun show(limit: PlanLimit) {
        name.text = words.short(limit)
        if (ground) ui.onGround(name) else name.setTextColor(ui.color(R.color.muted))
        figure.text = words.left(limit)
        val ink = if (Allowances.level(limit) == Level.EMPTY) R.color.danger else R.color.content
        if (ground) ui.onGround(figure, ink) else figure.setTextColor(ui.color(ink))
        bar.visibility = VISIBLE
        bar.show(limit)
    }

    /** Words in the lane's place, with no bar under them: when the account is back, or what keeps it from serving. */
    fun say(said: String, @ColorRes ink: Int) {
        name.text = said
        if (ground) ui.onGround(name, ink) else name.setTextColor(ui.color(ink))
        figure.text = null
        bar.visibility = GONE
    }

    companion object {
        private val FIGURE = Ui.Type.META.weighted(600)
        private const val BETWEEN = 8
        /** The least a lane is wide, so its bar has a length to be read by; and the most, whatever it is called. */
        private const val LEAST = 104f
        private const val MOST = 220

        /** One width for the lanes of [limits], with [said] in the place of one: as wide as their words are in the reader's own type size. */
        fun widthOf(ui: Ui, words: AllowanceWords, limits: List<PlanLimit>, said: List<String> = emptyList()): Int {
            val widest = limits.maxOfOrNull { ui.widthOf(words.short(it), Ui.Type.META) + ui.dp(BETWEEN) + ui.widthOf(words.left(it), FIGURE) } ?: 0
            return maxOf(widest, said.maxOfOrNull { ui.widthOf(it, Ui.Type.META) } ?: 0, ui.sp(LEAST).toInt()).coerceAtMost(ui.dp(MOST))
        }
    }
}
