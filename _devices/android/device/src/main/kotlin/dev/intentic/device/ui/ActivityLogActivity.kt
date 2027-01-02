package dev.intentic.device.ui

import android.os.Bundle
import android.text.format.DateUtils
import android.widget.LinearLayout
import dev.intentic.device.Graph
import dev.intentic.device.R
import dev.intentic.device.store.ActivityLog
import java.text.DateFormat
import java.util.Date

/** What the agent did on this phone or watch, newest first: the last 100 things. */
class ActivityLogActivity : LookActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        if (Graph.watch) {
            setTheme(R.style.Theme_IntenticDevice_Watch)
        }
        super.onCreate(savedInstanceState)
        val entries = Graph.log.last()
        if (Graph.watch) return onWatch(entries)
        val ui = Ui(this)
        val content = ui.column().apply { setPadding(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(32)) }
        content.addView(ui.body(if (entries.isEmpty()) getString(R.string.device_did_none) else getString(R.string.device_did_cut, entries.size), muted = true))
        val clock = DateFormat.getTimeInstance(DateFormat.SHORT)
        val dayFormat = DateFormat.getDateInstance(DateFormat.SHORT)
        val now = System.currentTimeMillis()
        for ((_, day) in entries.groupBy { dayFormat.format(Date(it.time)) }) {
            content.addView(ui.heading(DateUtils.getRelativeTimeSpanString(day.first().time, now, DateUtils.DAY_IN_MILLIS).toString()))
            content.addView(ui.group(day.map { entry -> entry(ui, entry, clock.format(Date(entry.time))) }))
        }
        ui.screen(this, getString(R.string.device_did), content)
    }

    /** What was done, what it was asked with, and how it went. */
    private fun entry(ui: Ui, entry: ActivityLog.Entry, at: String) =
        ui.row(Did.what(this, entry), note = listOfNotNull(Did.about(entry.args), Did.outcome(entry)).joinToString("\n").ifEmpty { null }, value = at)

    private fun onWatch(entries: List<ActivityLog.Entry>) {
        title = "Activity"
        val ui = Ui(this, compact = true)
        val content: LinearLayout = ui.column()
        if (entries.isEmpty()) {
            content.addView(ui.body("Nothing yet. What your agent does on this watch will be listed here."))
        } else {
            content.addView(ui.body("The last ${entries.size}, newest first. Text it sent to be typed or written is cut short here.", muted = true))
        }
        val format = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.MEDIUM)
        for (entry in entries) {
            val what = if (entry.tool == null) "" else "\n${entry.tool} ${entry.args.orEmpty()}"
            content.addView(ui.mono("${format.format(Date(entry.time))}$what\n${entry.text}"))
        }
        setContentView(ui.watchScreen(this, content).also { it.requestFocus() })
    }
}
