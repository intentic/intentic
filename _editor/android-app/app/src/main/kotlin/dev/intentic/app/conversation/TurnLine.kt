package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.ProgressBar
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.core.TurnNow
import dev.intentic.app.core.TurnPhase
import dev.intentic.app.ui.Ui

/**
 * What the run under way is at and how long it has gone, under the rows (the web's `ChatTurnStatus`): the one sign of it
 * before its first row, between two steps, and while its provider refuses it. It counts by itself, and only while it is
 * on screen.
 */
@SuppressLint("ViewConstructor")
class TurnLine(private val ui: Ui, private val ages: AgeText) : LinearLayout(ui.context) {
    private var now: TurnNow? = null
    private var low = false

    private val mark = ProgressBar(context, null, android.R.attr.progressBarStyleSmall).apply {
        isIndeterminate = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        // Its words start where a notice's do.
        layoutParams = LayoutParams(ui.dp(12), ui.dp(12)).apply { marginEnd = ui.dp(2) }
    }
    private val words = ui.text("", Ui.Type.META, R.color.muted).apply { fontFeatureSettings = "tnum" }
    private val tick = object : Runnable {
        override fun run() {
            say()
            postDelayed(this, SECOND)
        }
    }

    init {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(ui.dp(16), ui.dp(4), ui.dp(16), ui.dp(4))
        addView(mark)
        addView(words)
        visibility = GONE
    }

    fun show(now: TurnNow?) {
        if (now == this.now) return
        this.now = now
        mark.indeterminateTintList = ColorStateList.valueOf(ui.color(if (now?.phase == TurnPhase.Retrying) R.color.warning else R.color.link))
        stand()
    }

    /** Whether the screen has no room but for the words being written. */
    fun low(low: Boolean) {
        if (low == this.low) return
        this.low = low
        stand()
    }

    override fun onVisibilityAggregated(visible: Boolean) {
        super.onVisibilityAggregated(visible)
        removeCallbacks(tick)
        if (visible) tick.run()
    }

    private fun stand() {
        say()
        visibility = if (now == null || low) GONE else VISIBLE
    }

    private fun say() {
        val line = now?.let { spoken(it, System.currentTimeMillis()) } ?: return
        if (words.text.toString() == line) return
        words.text = line
        contentDescription = line.ifEmpty { context.getString(R.string.ui_status_working) }
    }

    private fun spoken(turn: TurnNow, at: Long): String {
        // A refused run is counted to its next try, never from its start.
        if (turn.phase == TurnPhase.Retrying) return listOf(refusal(turn), retry(turn, at)).joinToString(" · ")
        // Over from the press, however long the last step takes to let go.
        if (turn.phase == TurnPhase.Stopping) return context.getString(R.string.agents_agent_status_stopping)
        val said = when (turn.phase) {
            TurnPhase.Preparing -> "${context.getString(R.string.chat_chat_turn_status_preparing)} · ${context.getString(R.string.chat_chat_turn_status_not_sent_yet)}"
            TurnPhase.Children -> turn.children.toInt().let { context.resources.getQuantityString(R.plurals.chat_chat_turn_status_waiting_on_subagents, it, it) }
            TurnPhase.Thinking -> context.getString(R.string.chat_chat_turn_status_thinking)
            // Its row, right over this line, says the step.
            else -> null
        }
        val clock = turn.startedAt?.let { ages.elapsed((at - it.toLong()) / SECOND) }
        return listOfNotNull(said, clock).joinToString("  ")
    }

    // Capacity, the account's rate limit, or a fault: each is waited out differently.
    private fun refusal(turn: TurnNow): String = context.getString(
        when (turn.refused?.toInt()) {
            529 -> R.string.chat_chat_turn_status_provider_at_capacity
            429 -> R.string.chat_chat_turn_status_provider_rate_limiting
            else -> R.string.chat_chat_turn_status_provider_not_responding
        },
    )

    private fun retry(turn: TurnNow, at: Long): String {
        val due = turn.retryAt?.toLong() ?: return context.getString(R.string.chat_chat_turn_status_retrying_attempt, turn.attempt.toString())
        if (due - at < CLOCK_FROM) return context.getString(R.string.chat_chat_turn_status_retrying_in, ages.elapsed((due - at) / SECOND))
        val day = if (DateUtils.isToday(due)) 0 else DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY
        return context.getString(R.string.chat_chat_turn_status_retrying_at, DateUtils.formatDateTime(context, due, DateUtils.FORMAT_SHOW_TIME or day))
    }

    private companion object {
        const val SECOND = 1_000L
        /** A wait this long is told by its clock time: "165h 22m" is arithmetic. */
        const val CLOCK_FROM = 90 * DateUtils.MINUTE_IN_MILLIS
    }
}
