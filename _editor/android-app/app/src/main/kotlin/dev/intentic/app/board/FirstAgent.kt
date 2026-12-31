package dev.intentic.app.board

import android.annotation.SuppressLint
import android.view.Gravity
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * The first agent's place on a sandbox nobody has given work yet (`FirstAgentSlot.vue`): what an agent does with a task, and
 * a few tasks to begin from. A press fills the new agent's box and sends nothing ([write], null words for a box of one's own):
 * the reader sends their own first turn.
 */
@SuppressLint("ViewConstructor")
class FirstAgent(private val ui: Ui, private val write: (String?) -> Unit) : LinearLayout(ui.context) {
    private var shown = emptyList<PageStarter>()

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        visibility = GONE
    }

    /** Draws a press for each of [starters]; nothing at all for none. */
    fun show(starters: List<PageStarter>) {
        visibility = if (starters.isEmpty()) GONE else VISIBLE
        if (starters == shown) return
        shown = starters
        removeAllViews()
        addView(
            ui.text(context.getString(R.string.agents_first_agent_slot_title), Ui.Type.HEADER).apply {
                gravity = Gravity.CENTER
                ui.onGround(this, R.color.content)
                ViewCompat.setAccessibilityHeading(this, true)
            },
        )
        addView(
            ui.body(context.getString(R.string.agents_first_agent_slot_line)).apply {
                gravity = Gravity.CENTER
                ui.onGround(this)
                setPadding(0, ui.dp(4), 0, ui.dp(12))
            },
        )
        for (one in starters) addView(press(one.label, Ui.Tier.BORING) { write(one.prompt) })
        addView(press(context.getString(R.string.agents_first_agent_slot_write_your_own), Ui.Tier.QUIET) { write(null) })
    }

    private fun press(label: String, tier: Ui.Tier, onClick: () -> Unit) = ui.button(label, tier, onClick = onClick).apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
}
