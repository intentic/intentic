package dev.intentic.app.shell

import android.view.Gravity
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Plate
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui

/**
 * A sandbox's logo with no picture (the web's `SandboxLogo.vue`): its name's first letter on a small raised tile, 30 dp
 * square and 9 round as the board's top bar and the sandbox sheet draw it (the mock's `.sbx-logo`). Redesign area 3.
 */
fun sandboxLogo(ui: Ui, name: String, size: Int = 30): TextView =
    ui.text(letterOf(name), Ui.Type(size * LETTER, 600, 1f), R.color.logo_content).apply {
        gravity = Gravity.CENTER
        includeFontPadding = false
        importantForAccessibility = TextView.IMPORTANT_FOR_ACCESSIBILITY_NO
        val radius = size * RADIUS
        background = Plate(
            corners = FloatArray(4) { ui.px(radius) },
            colors = intArrayOf(ui.color(R.color.logo)),
            hair = ui.px(1f),
            shadow = Shadow.of(ui.context, Lift.RAISED, radius, ui.night),
        )
        layoutParams = android.widget.LinearLayout.LayoutParams(ui.dp(size), ui.dp(size))
    }

/** Its letter, as the web upper-cases it; a name with none draws none. */
fun letterOf(name: String): String = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase().orEmpty()

// The mock's 14 px letter on a 30 px tile, 9 round: the same proportions at any size.
private const val LETTER = 14f / 30f
private const val RADIUS = 9f / 30f
