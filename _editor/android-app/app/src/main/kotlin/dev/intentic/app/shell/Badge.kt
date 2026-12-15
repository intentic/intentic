package dev.intentic.app.shell

import android.view.Gravity
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * A count in the badge's pill, standing in a row rather than on a tile (the mock's `.badge.static`): 18 dp tall, its
 * figure at 10.5, the bottom bar's badge colours. Redesign area 3.
 */
fun countBadge(ui: Ui, count: Int): TextView =
    ui.text(badgeFigure(count), BADGE_TYPE, R.color.badge_content).apply {
        gravity = Gravity.CENTER
        includeFontPadding = false
        minWidth = ui.dp(18)
        height = ui.dp(18)
        setPadding(ui.dp(5), 0, ui.dp(5), 0)
        background = ui.surface(R.color.badge, radius = 9)
        importantForAccessibility = TextView.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

/** The figure a badge shows: past 99 it says 99+, as the web's rail does. */
fun badgeFigure(count: Int): String = if (count > MOST) "$MOST+" else count.toString()

/** The badge's figure: 10.5, semibold, set tight in its pill. */
val BADGE_TYPE = Ui.Type(10.5f, 600, 1f)

private const val MOST = 99
