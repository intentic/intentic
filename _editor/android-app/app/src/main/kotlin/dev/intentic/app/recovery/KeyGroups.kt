package dev.intentic.app.recovery

import android.annotation.SuppressLint
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.ui.Ui
import dev.intentic.device.platform.Sealed

/**
 * A key's five groups, numbered as the PC asks for them ("Type group 3 of the key"), in large letters of the code face, so
 * that each is found by its number and read off one letter at a time. Hidden, each group is five dots of the same width, so
 * that showing it moves nothing.
 *
 * Every view here is [Sealed]: TalkBack says each group as "Group 3: D I C B N", letter by letter, and no agent, screenshot
 * or other accessibility service gets any of it. The letters cannot be selected or copied.
 */
@SuppressLint("ViewConstructor")
class KeyGroups(private val ui: Ui) : LinearLayout(ui.context) {
    private val rows = (1..RecoveryKey.GROUPS).map { Row(it) }

    init {
        orientation = VERTICAL
        background = ui.cardFace()
        setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(12))
        rows.forEach { addView(it.view) }
        Sealed.mark(this)
    }

    /** The groups on show, or null for each to stand hidden. */
    fun show(groups: List<String>?) {
        rows.forEachIndexed { index, row -> row.say(groups?.getOrNull(index)) }
    }

    private inner class Row(private val n: Int) {
        private val number = ui.text("$n", NUMBER, R.color.muted).apply {
            fontFeatureSettings = "tnum"
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.widthOf("${RecoveryKey.GROUPS}", NUMBER) + ui.dp(18), LayoutParams.WRAP_CONTENT)
        }
        private val letters: TextView = ui.text(HIDDEN, LETTERS).apply {
            letterSpacing = SPACING
            maxLines = 1
            setTextIsSelectable(false)
            isLongClickable = false
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        val view: View = ui.row(number, letters).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = ui.dp(48)
            // One node for TalkBack: the number and its letters, said as one.
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
            ViewCompat.setScreenReaderFocusable(this, true)
        }

        fun say(group: String?) {
            letters.text = group ?: HIDDEN
            letters.setTextColor(ui.color(if (group == null) R.color.faint else R.color.content))
            view.contentDescription = if (group == null) {
                context.getString(R.string.recovery_keys_hidden, "$n")
            } else {
                context.getString(R.string.recovery_keys_group, "$n", group.toList().joinToString(" "))
            }
        }
    }

    private companion object {
        val NUMBER = Ui.Type(17.6f, 600, 1.2f)
        val LETTERS = Ui.Type(30f, 500, 1.2f, R.font.jetbrains_mono)
        const val SPACING = 0.16f
        const val HIDDEN = "•••••"
    }
}
