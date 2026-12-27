package dev.intentic.app.usage

import android.annotation.SuppressLint
import android.view.Gravity
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.conversation.ProviderMarks
import dev.intentic.app.ui.Ui

/**
 * What the accounts have left, over the board's lanes and gone with them as the board is scrolled: a gauge for each
 * provider, its mark beside the limits of the account an agent started now would spend. One provider's limits stand side
 * by side across the screen; more providers stand in a row, their limits one over the other, and scroll sideways. A press
 * opens [UsageSheet], where every account and limit is.
 */
@SuppressLint("ViewConstructor")
class UsageStrip(private val ui: Ui, private val open: (provider: String) -> Unit) : HorizontalScrollView(ui.context) {
    private val words = AllowanceWords(ui.context)
    private val row = ui.row().apply { gravity = Gravity.TOP }
    private val gauges = ArrayList<GaugeView>()
    private var alone = false

    init {
        isHorizontalScrollBarEnabled = false
        isFillViewport = true
        clipToPadding = false
        overScrollMode = OVER_SCROLL_IF_CONTENT_SCROLLS
        setPadding(ui.dp(16 - PAD), ui.dp(4), ui.dp(16 - PAD), 0)
        addView(row)
    }

    fun bind(shown: List<Gauge>) {
        val lanes = AllowanceLane.widthOf(ui, words, shown.flatMap { it.lanes }, shown.mapNotNull { words.standing(it.account) })
        // Side by side where both halves of the screen hold their words; in a large type size they stand as the others do.
        val half = (resources.displayMetrics.widthPixels - ui.dp(2 * 16 + MARK + 10 + BETWEEN)) / 2
        val single = shown.size == 1 && lanes <= half
        if (gauges.size != shown.size || alone != single) {
            alone = single
            gauges.clear()
            row.removeAllViews()
            repeat(shown.size) {
                GaugeView(single).also { gauge ->
                    gauges += gauge
                    row.addView(gauge)
                }
            }
        }
        shown.forEachIndexed { at, gauge -> gauges[at].bind(gauge, lanes) }
    }

    private inner class GaugeView(private val wide: Boolean) : LinearLayout(ui.context) {
        private val mark = ImageView(context).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(MARK), ui.dp(MARK)).apply { marginEnd = ui.dp(10) }
        }
        private val lanes = List(Allowances.LANES) { at ->
            AllowanceLane(ui, words, ground = true).apply {
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                layoutParams = if (wide) {
                    LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { if (at > 0) marginStart = ui.dp(BETWEEN) }
                } else {
                    LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { if (at > 0) topMargin = ui.dp(6) }
                }
            }
        }
        private val stack = LinearLayout(context).apply {
            orientation = if (wide) HORIZONTAL else VERTICAL
            layoutParams = if (wide) LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f) else LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
            lanes.forEach(::addView)
        }

        init {
            orientation = HORIZONTAL
            minimumHeight = ui.dp(48)
            gravity = if (wide) Gravity.CENTER_VERTICAL else Gravity.TOP
            setPadding(ui.dp(PAD), ui.dp(6), ui.dp(PAD), ui.dp(6))
            background = ui.press(null, 12f)
            isClickable = true
            isFocusable = true
            addView(mark)
            addView(stack)
            layoutParams = if (wide) LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f) else LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
        }

        /** [width]: every gauge's, where they stand in a row. */
        fun bind(gauge: Gauge, width: Int) {
            if (!wide && stack.layoutParams.width != width) stack.layoutParams = stack.layoutParams.apply { this.width = width }
            val drawable = ProviderMarks.drawable(gauge.provider.id).takeIf { it != 0 } ?: R.drawable.glyph_sparkles
            mark.setImageDrawable(ui.icon(drawable, R.color.lane))
            val standing = words.standing(gauge.account)
            // One that cannot serve says when it can, or what is wrong, in the place of its second limit.
            val limits = if (standing == null) gauge.lanes else gauge.lanes.take(1)
            limits.forEachIndexed { at, limit -> lanes[at].show(limit) }
            if (standing != null) lanes[limits.size].say(standing, if (gauge.account.until == null) R.color.danger else R.color.lane)
            val filled = limits.size + if (standing != null) 1 else 0
            lanes.forEachIndexed { at, lane -> lane.visibility = if (at < filled) VISIBLE else GONE }
            contentDescription = (listOf(gauge.provider.label) + limits.map { "${words.long(it)} ${words.left(it)}" } + listOfNotNull(standing)).joinToString(", ")
            setOnClickListener { open(gauge.provider.id) }
        }
    }

    private companion object {
        const val MARK = 18
        /** A gauge's press reaches this far past what it shows. */
        const val PAD = 8
        const val BETWEEN = 20
    }
}
