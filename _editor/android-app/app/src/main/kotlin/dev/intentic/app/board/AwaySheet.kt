package dev.intentic.app.board

import android.app.Activity
import android.graphics.text.LineBreaker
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
 * "I'm leaving", from the board's moon (redesign area 3b): the web's panel (`BoardAway.vue`) as a phone sheet. One
 * sentence, then who answers what while you are gone, drawn ([AwayFigure]) before anyone presses it, since it decides
 * things in the owner's name, over the way to where that is decided; once left, since when. All settings opens the switch and the minutes agents otherwise wait where they are kept
 * (the web's Sandbox ▸ Agent ▸ Finishing): the panel's own are not drawn here. The shell keeps one and [prepare]s it
 * while the app is idle.
 */
class AwaySheet(private val activity: Activity, private val place: (path: String, title: String) -> Unit) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private val clock = DateFormat.getTimeFormat(activity)
    private var away: WhenAway? = null
    private var busy = false

    private val heading = ui.text(activity.getString(R.string.agents_board_away_keep_going), Ui.Type.HEADER).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED
        ViewCompat.setAccessibilityHeading(this, true)
    }
    private val since = ui.text("", Ui.Type.BODY, R.color.subtle).apply { gravity = Gravity.CENTER_HORIZONTAL }
    private val figure = AwayFigure(ui)
    private val refusal = ui.text("", Ui.Type.META, R.color.danger).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val leave = ui.button(activity.getString(R.string.agents_board_away_leave), Ui.Tier.ACCENT, glyph = R.drawable.glyph_moon) { press(leaving = true) }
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
        val rules = activity.getString(R.string.sandbox_agent_proceed_change_in_guardrails)
        val guardrails = ui.button(rules, Ui.Tier.QUIET) {
            sheet.dismiss()
            place(GUARDRAILS, rules)
        }.apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                topMargin = ui.dp(4)
            }
        }
        val words = ui.column(ui.spaced(heading), ui.spaced(since, top = 2), ui.spaced(figure, top = 20), guardrails, ui.spaced(refusal, top = 12)).apply {
            setPadding(ui.dp(20), ui.dp(8), ui.dp(20), ui.dp(12))
        }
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

    private fun fill() {
        val away = away ?: return
        val left = away.leftAt
        since.visibility = if (left == null) View.GONE else View.VISIBLE
        if (left != null) since.text = activity.getString(R.string.agents_board_away_when_left, clock.format(Date(left.toLong())))
        figure.show(savesQuestions = away.defer)
        leave.visibility = if (left == null) View.VISIBLE else View.GONE
        stay.visibility = if (left == null) View.GONE else View.VISIBLE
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
        const val GUARDRAILS = "/sandbox/guardrails"
    }
}
