package dev.intentic.app.board

import android.app.Activity
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestLeaveInner
import dev.intentic.app.core.WhenAway
import dev.intentic.app.ui.Ui
import java.util.Date

/**
 * "I'm leaving", from the board's moon (redesign area 3b): the web's panel (`BoardAway.vue`) as a phone sheet. Its
 * heading offers it or says it is so, with the line under it saying how long it holds; then what it does, said before
 * anyone presses it, since it decides things in the owner's name. All settings opens the switch and the minutes agents
 * otherwise wait where they are kept (the web's Sandbox ▸ Agent ▸ Finishing): the panel's own are not drawn here. The
 * shell keeps one and [prepare]s it while the app is idle.
 */
class AwaySheet(private val activity: Activity, private val place: (path: String, title: String) -> Unit) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private val clock = DateFormat.getTimeFormat(activity)
    private var away: WhenAway? = null
    private var busy = false

    private val heading = ui.text("", Ui.Type.HEADER).apply { ViewCompat.setAccessibilityHeading(this, true) }
    private val holds = ui.text("", Ui.Type.BODY, R.color.subtle)
    private val effect = ui.text("", Ui.Type.BODY, R.color.muted)
    private val still = ui.text(activity.getString(R.string.agents_board_away_still_asks), Ui.Type.META, R.color.subtle)
    private val refusal = ui.text("", Ui.Type.META, R.color.danger).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val leave = ui.button(activity.getString(R.string.agents_board_away_leave), Ui.Tier.ACCENT) { press(leaving = true) }.apply {
        setCompoundDrawablesRelative(ui.icon(R.drawable.glyph_moon, R.color.button_accent_content).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null)
        compoundDrawablePadding = ui.dp(6)
    }
    private val stay = ui.button(activity.getString(R.string.agents_board_away_stay), Ui.Tier.BORING) { press(leaving = false) }
    private var built = false

    fun prepare() {
        build()
        sheet.prepare()
    }

    fun show(away: WhenAway) {
        this.away = away
        build()
        refusal.visibility = View.GONE
        fill()
        sheet.show()
    }

    /** The setting again, from the core: a sheet on screen says it; with none (another sandbox, a tier lost) it goes. */
    fun refresh(away: WhenAway?) {
        if (!sheet.showing || away == this.away) return
        if (away == null) {
            sheet.dismiss()
            return
        }
        this.away = away
        fill()
    }

    private fun build() {
        if (built) return
        built = true
        val words = ui.column(heading, holds, effect, still, refusal).apply {
            setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0)
            (holds.layoutParams as? LinearLayout.LayoutParams)?.topMargin = ui.dp(2)
        }
        for (line in listOf(effect, refusal)) {
            line.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(12) }
        }
        still.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(4) }
        val title = activity.getString(R.string.agents_board_away_all_settings)
        val settings = ui.button(title, Ui.Tier.QUIET) {
            sheet.dismiss()
            place(SETTINGS, title)
        }
        val acts = ui.row(settings, View(activity).apply { layoutParams = LinearLayout.LayoutParams(0, 0, 1f) }, leave, stay).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ui.dp(12), ui.dp(12), ui.dp(16), 0)
        }
        sheet.body.addView(words)
        sheet.body.addView(acts)
    }

    // The web panel's words: its heading, how long it holds, what it does, and its one press.
    private fun fill() {
        val away = away ?: return
        val since = away.leftAt
        heading.text = activity.getString(if (since == null) R.string.agents_board_away_leave else R.string.agents_board_away_left)
        holds.text = when {
            since != null -> activity.getString(R.string.agents_board_away_when_left, clock.format(Date(since.toLong())))
            away.carryOn -> activity.getString(R.string.agents_board_away_when_skips, away.afterMinutes.toString())
            else -> activity.getString(R.string.agents_board_away_when_back)
        }
        effect.text = activity.getString(if (away.defer) R.string.agents_board_away_defer else R.string.agents_board_away_decide)
        leave.visibility = if (since == null) View.VISIBLE else View.GONE
        stay.visibility = if (since == null) View.GONE else View.VISIBLE
    }

    // The core reads the setting fresh and writes it back with only this moved; a refusal is said under the words, in the
    // daemon's own, and the sheet stays for another try.
    private fun press(leaving: Boolean) {
        if (busy) return
        busy = true
        refusal.visibility = View.GONE
        Calls.send(Request.Leave(RequestLeaveInner(leaving = leaving))) { outcome ->
            busy = false
            if (outcome is Outcome.Failed) {
                refusal.text = outcome.content.message
                refusal.visibility = View.VISIBLE
            } else {
                sheet.dismiss()
            }
        }
    }

    private companion object {
        // The legacy route of the setting's group (`page.sandboxSettings("agent", {section: "finishing"})` and its hash).
        const val SETTINGS = "/sandbox/agent?section=finishing#setting-agent-when-away"
    }
}
