package dev.intentic.device.rules

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import dev.intentic.device.ui.Ui
import java.text.DateFormat
import java.util.Date

/** Every signal this phone has sent its sandbox, or still will, newest first and in full: the words here are the words sent. */
class ReportedActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "What was reported"
        val ui = Ui(this)
        val content = ui.column().apply { setPadding(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(24)) }
        val shown = RulesRuntime.keeper.log.shown(SHOWN)
        content.addView(ui.body(if (shown.isEmpty()) "Nothing yet." else "The last ${shown.size}, newest first. This is everything this phone's rules made it say.", muted = true))
        shown.forEach { content.addView(ui.body(line(it))) }
        RulesScreens.show(this, content)
    }

    companion object {
        private const val SHOWN = 200

        fun line(shown: SignalLog.Shown): String {
            val at = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(shown.json.optLong("at")))
            val rules = RulesRuntime.keeper.view().policy
            return "$at  ${RulesScreens.words().signal(shown.json) { rules?.rule(it) }}${if (shown.sent) "" else " (not sent yet)"}"
        }
    }
}
