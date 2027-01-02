package dev.intentic.device.rules

import android.os.Bundle
import dev.intentic.device.ui.LookActivity
import dev.intentic.device.ui.Ui
import java.text.DateFormat
import java.util.Date

/** Every signal this phone has sent its sandbox, or still will, newest first and in full: the words here are the words sent. */
class ReportedActivity : LookActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val ui = Ui(this)
        val content = ui.column().apply { setPadding(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(32)) }
        val shown = RulesRuntime.keeper.log.shown(SHOWN)
        content.addView(ui.body(if (shown.isEmpty()) "Nothing yet." else "The last ${shown.size}, newest first. This is everything this phone's rules made it say.", muted = true))
        val format = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
        val policy = RulesRuntime.keeper.policy()
        val words = RulesScreens.words()
        shown.forEach { content.addView(ui.body(line(it, format, policy, words))) }
        ui.screen(this, "What was reported", content)
    }

    companion object {
        private const val SHOWN = 200

        fun line(
            shown: SignalLog.Shown,
            format: DateFormat = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT),
            policy: Policy? = RulesRuntime.keeper.policy(),
            words: Words = RulesScreens.words(),
        ): String {
            val at = format.format(Date(shown.json.optLong("at")))
            return "$at  ${words.signal(shown.json) { policy?.rule(it) }}${if (shown.sent) "" else " (not sent yet)"}"
        }
    }
}
