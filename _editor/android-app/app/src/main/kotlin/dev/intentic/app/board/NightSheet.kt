package dev.intentic.app.board

import android.app.Activity
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.NightHours
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestNightInner
import dev.intentic.app.ui.Ui
import java.util.Date

/**
 * The night's sheet, from the board's moon (redesign area 3b): the web's night panel (`BoardNight.vue`) as a phone
 * sheet. Its heading offers a night or says until when it is one, the line under it when it ends; then what a night
 * does, said before anyone starts one, since it decides things in the owner's name. All settings opens the hours where
 * they are kept (the web's Sandbox ▸ Agent ▸ Finishing), which is also where the nightly hours are switched and moved:
 * the panel's own switch and times are not drawn here. Good night begins a night, End night ends one begun by hand;
 * inside the owner's hours there is nothing to end. The shell keeps one and [prepare]s it while the app is idle.
 */
class NightSheet(private val activity: Activity, private val place: (path: String, title: String) -> Unit) {
    private val sheet = Sheet(activity)
    private val ui = sheet.ui
    private val ages = AgeText(activity)
    private val clock = DateFormat.getTimeFormat(activity)
    private var hours: NightHours? = null
    private var busy = false

    private val heading = ui.text("", Ui.Type.HEADER).apply { ViewCompat.setAccessibilityHeading(this, true) }
    private val ends = ui.text("", Ui.Type.BODY, R.color.subtle)
    private val effect = ui.text("", Ui.Type.BODY, R.color.muted)
    private val still = ui.text(activity.getString(R.string.agents_board_night_still_asks), Ui.Type.META, R.color.subtle)
    private val refusal = ui.text("", Ui.Type.META, R.color.danger).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val begin = ui.button(activity.getString(R.string.agents_board_night_good_night), Ui.Tier.ACCENT) { press(begin = true) }.apply {
        setCompoundDrawablesRelative(ui.icon(R.drawable.glyph_moon, R.color.button_accent_content).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null)
        compoundDrawablePadding = ui.dp(6)
    }
    private val end = ui.button(activity.getString(R.string.agents_board_night_end), Ui.Tier.BORING) { press(begin = false) }
    private var built = false

    fun prepare() {
        build()
        sheet.prepare()
    }

    fun show(hours: NightHours) {
        this.hours = hours
        build()
        refusal.visibility = View.GONE
        fill()
        sheet.show()
    }

    /** The hours again, from the core: a sheet on screen says them; with none (another sandbox, a tier lost) it goes. */
    fun refresh(hours: NightHours?) {
        if (!sheet.showing || hours == this.hours) return
        if (hours == null) {
            sheet.dismiss()
            return
        }
        this.hours = hours
        fill()
    }

    private fun build() {
        if (built) return
        built = true
        val words = ui.column(heading, ends, effect, still, refusal).apply {
            setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0)
            (ends.layoutParams as? LinearLayout.LayoutParams)?.topMargin = ui.dp(2)
        }
        for (line in listOf(effect, refusal)) {
            line.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(12) }
        }
        still.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(4) }
        val title = activity.getString(R.string.agents_board_night_all_settings)
        val settings = ui.button(title, Ui.Tier.QUIET) {
            sheet.dismiss()
            place(SETTINGS, title)
        }
        val acts = ui.row(settings, View(activity).apply { layoutParams = LinearLayout.LayoutParams(0, 0, 1f) }, begin, end).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(ui.dp(12), ui.dp(12), ui.dp(16), 0)
        }
        sheet.body.addView(words)
        sheet.body.addView(acts)
    }

    // The web panel's words for the night at this moment: its heading, when it ends, what it does, and its one press.
    private fun fill() {
        val hours = hours ?: return
        val now = System.currentTimeMillis()
        val night = BoardNight.of(hours, now)
        val morning = clock.format(Date(night.until))
        val span = ages.elapsed((night.until - now) / 1000)
        heading.text = if (night.lit) {
            activity.getString(R.string.agents_board_night_heading_night, morning)
        } else {
            activity.getString(R.string.agents_board_night_heading_day)
        }
        ends.text = when (night) {
            is BoardNight.Hand -> activity.getString(R.string.agents_board_night_when_hand, clock.format(Date(night.since)), span)
            is BoardNight.Hours -> activity.getString(R.string.agents_board_night_when_hours, span)
            is BoardNight.Day -> activity.getString(R.string.agents_board_night_when_day, morning, span)
        }
        effect.text = activity.getString(if (hours.defer) R.string.agents_board_night_defer else R.string.agents_board_night_decide)
        begin.visibility = if (night is BoardNight.Day) View.VISIBLE else View.GONE
        end.visibility = if (night is BoardNight.Hand) View.VISIBLE else View.GONE
    }

    // The core reads the settings fresh and writes them back with only the night begun by hand moved; a refusal is said
    // under the words, in the daemon's own, and the sheet stays for another try.
    private fun press(begin: Boolean) {
        if (busy) return
        busy = true
        refusal.visibility = View.GONE
        Calls.send(Request.Night(RequestNightInner(begin = begin))) { outcome ->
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
        // The legacy route of the hours' card (`page.sandboxSettings("agent", {section: "finishing"})` and its hash).
        const val SETTINGS = "/sandbox/agent?section=finishing#setting-agent-night-hours"
    }
}

/** The moon's words when lit: "until 07:00", on the reader's own clock. */
fun nightUntil(context: android.content.Context, night: BoardNight): String =
    context.getString(R.string.agents_board_night_until, DateFormat.getTimeFormat(context).format(Date(night.until)))
