package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.EndingKind
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.SessionJob
import dev.intentic.app.ui.Ui

/** What the dock's strips ask of the screen. */
interface DockHost : AskHost {
    /** Carries the turn on where it stopped (Continue, Try again). */
    fun carryOn()

    fun restore()

    fun land()

    /** The conversation's Changes, where its work is reviewed. */
    fun review()

    fun stopJob(job: String)

    /** The way out of a wall the same turn keeps hitting: the conversation carried into a new chat. */
    fun newChat()

    fun cancelEdit()
}

/** A message being edited: replaced, with [drops] - 1 below it, by the next send. */
data class Editing(val messageId: String, val drops: Int)

/**
 * What sits over the composer, as the web's dock: the strips about the session (archived, a wall the turn keeps
 * hitting, the turn's stop, jobs left running, work to land, an edit under way), then every card waiting on a person,
 * the open one whole and the rest folded to a line. Capped to part of the screen, so the transcript keeps room.
 */
@SuppressLint("ViewConstructor")
class AskDock(private val ui: Ui, private val host: DockHost) : ScrollView(ui.context) {
    private val context = ui.context
    private val cards = AskCards(ui, host)
    private val strips = ui.column()
    private val asks = ui.column()
    private var shownAsks: List<AskCard> = emptyList()
    private var shownStrips: Any? = null
    private var picked: String? = null
    private var folded = false
    private var seen = HashSet<String>()

    init {
        isFillViewport = false
        addView(ui.column(strips, asks).apply { setPadding(ui.dp(12), 0, ui.dp(12), 0) })
        ViewCompat.setAccessibilityPaneTitle(this, context.getString(R.string.chat_ask_dock_waiting_on_you))
    }

    // At most this share of the screen above the keyboard: the transcript keeps the rest.
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val room = (parent as? View)?.height?.takeIf { it > 0 } ?: resources.displayMetrics.heightPixels
        val cap = (room * SHARE).toInt()
        val wanted = MeasureSpec.getSize(heightMeasureSpec)
        super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(minOf(cap, if (wanted > 0) wanted else cap), MeasureSpec.AT_MOST))
    }

    /** The strips, from the session's facts as they last came; nothing changes on screen while they read the same. */
    fun strips(facts: SessionFacts?, live: Boolean, editing: Editing?) {
        val state = Triple(facts, live, editing)
        if (state == shownStrips) return
        shownStrips = state
        strips.removeAllViews()
        editing?.let { edit ->
            val detail = if (edit.drops > 1) context.getString(R.string.chat_chat_pane_below_replaced_send, (edit.drops - 1).toString())
            else context.getString(R.string.chat_chat_pane_replaced_send)
            add(strips, strip(R.drawable.ic_msg_edit, R.color.link, context.getString(R.string.chat_chat_pane_editing_message), detail,
                quiet(R.string.chat_chat_pane_cancel_edit) { host.cancelEdit() }))
        }
        if (facts == null) return
        if (facts.archived) {
            add(strips, strip(R.drawable.ic_session_archive, R.color.subtle, context.getString(R.string.chat_chat_pane_notices_archived),
                context.getString(R.string.chat_chat_pane_notices_archived_detail), quiet(R.string.ui_action_restore) { host.restore() }))
            return
        }
        if (live) return
        facts.wayOut?.let { wall ->
            val count = wall.repeats.toInt()
            val said = when {
                wall.workspace && count >= 2 -> context.getString(R.string.chat_way_out_workspace_repeated, count.toString())
                wall.workspace -> context.getString(R.string.chat_way_out_workspace)
                else -> context.getString(R.string.chat_way_out_repeated, count.toString())
            }
            add(strips, strip(R.drawable.ic_status_warning, R.color.warning, said, null,
                quiet(R.string.chat_way_out_try_again) { host.carryOn() },
                bright(R.string.chat_way_out_new_conversation) { host.newChat() }))
        } ?: facts.press?.let { press ->
            val said = context.getString(
                when (press.reason) {
                    EndingKind.Limit -> if (press.ran) R.string.chat_turn_break_limit_status_kept else R.string.chat_turn_break_limit_status_refused
                    EndingKind.Outage -> R.string.chat_turn_break_outage_status
                    EndingKind.Flagged -> if (press.ran) R.string.chat_turn_break_flagged_status_kept else R.string.chat_turn_break_flagged_status
                    EndingKind.Stopped -> R.string.chat_turn_break_stopped_status
                },
            )
            add(strips, strip(R.drawable.ic_status_stopped, R.color.subtle, said, null, bright(R.string.ui_action_continue) { host.carryOn() }))
        }
        if (facts.jobs.isNotEmpty()) add(strips, jobs(facts.jobs))
        when (facts.status) {
            "ready" -> {
                val files = facts.diffFiles?.toInt()
                val detail = files?.let {
                    "${context.resources.getQuantityString(R.plurals.chat_chat_land_strip_files, it, it.toString())}  +${facts.diffInsertions ?: 0u}  −${facts.diffDeletions ?: 0u}"
                }
                add(strips, strip(R.drawable.ic_msg_fork, R.color.success, context.getString(R.string.agents_agent_status_ready_to_land), detail,
                    quiet(R.string.shared_review) { host.review() }, bright(R.string.agents_words_land_now) { host.land() }))
            }
            "landing" -> add(strips, strip(null, R.color.link, context.getString(R.string.agents_words_landing), null))
            "conflict" -> add(strips, strip(R.drawable.ic_status_warning, R.color.warning, context.getString(R.string.agents_agent_status_land_conflict), null,
                quiet(R.string.agents_agent_status_see_what_blocked) { host.review() }))
        }
    }

    /** The cards waiting, oldest first. A card the reader opened stays open while newer ones arrive. */
    fun asks(list: List<AskCard>) {
        val ids = list.map { it.card.requestId }
        // A card the reader has not seen opens the dock again: it is the next step there is.
        if (ids.any { it !in seen }) folded = false
        seen = ids.toHashSet()
        if (list == shownAsks) return
        shownAsks = list
        draw()
    }

    /** From a card's stub in the transcript: opens the dock on it. */
    fun answer(requestId: String) {
        picked = requestId
        folded = false
        draw()
        post { fullScroll(View.FOCUS_DOWN) }
    }

    /** Folds the open card to its line, as asking to see where it was made asks for the transcript. */
    fun fold() {
        if (folded) return
        folded = true
        draw()
    }

    private fun draw() {
        asks.removeAllViews()
        val list = shownAsks
        val open = if (folded) null else (list.firstOrNull { it.card.requestId == picked } ?: list.firstOrNull())
        for (ask in list) {
            val view = if (ask == open) cards.open(ask) { fold() }
            else cards.line(ask) {
                picked = ask.card.requestId
                folded = false
                draw()
            }
            add(asks, view.apply { background = ui.surface(R.color.primary_tint, radius = 12) })
        }
    }

    // The jobs a turn left running, each with its press to end it.
    private fun jobs(jobs: List<SessionJob>): View {
        val stuck = jobs.any { it.waitingSince != null }
        val column = ui.column()
        column.addView(strip(R.drawable.ic_status_awaiting, if (stuck) R.color.warning else R.color.subtle, context.getString(R.string.chat_chat_left_running_title),
            context.getString(if (stuck) R.string.chat_chat_left_running_stuck_at_prompt else R.string.chat_chat_left_running_left_for_you)).apply { background = null })
        val now = System.currentTimeMillis()
        for (job in jobs) {
            val waiting = job.waitingSince
            val detail = if (waiting != null) context.getString(R.string.chat_chat_left_running_at_prompt, elapsed(now - waiting.toLong()), job.program.orEmpty())
            else context.getString(R.string.chat_chat_left_running_running, elapsed(now - job.startedAt.toLong()))
            val words = ui.column(
                ui.text(job.label, 14f, 500, R.color.content).apply {
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                },
                ui.text(detail, 12f, 400, if (waiting != null) R.color.warning else R.color.subtle),
            ).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
            column.addView(ui.row(words, quiet(R.string.ui_action_stop) { host.stopJob(job.id) }).apply {
                setPadding(ui.dp(42), 0, ui.dp(8), ui.dp(4))
            })
        }
        column.background = ui.surface(R.color.line_subtle, radius = 12)
        return column
    }

    /** One line of the dock: a glyph (a spinner when null), what it says, and its presses at the foot. */
    private fun strip(icon: Int?, @ColorRes tint: Int, title: CharSequence, detail: CharSequence?, vararg presses: View): View {
        val mark: View = if (icon == null) ProgressBar(context, null, android.R.attr.progressBarStyleSmall).apply {
            isIndeterminate = true
            indeterminateTintList = ColorStateList.valueOf(ui.color(tint))
        } else ImageView(context).apply { setImageDrawable(ui.icon(icon, tint)) }
        mark.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        mark.layoutParams = LinearLayout.LayoutParams(ui.dp(18), ui.dp(18)).apply {
            marginEnd = ui.dp(12)
            topMargin = ui.dp(2)
        }
        val words = ui.column(ui.text(title, 14f, 600, R.color.content)).apply {
            detail?.let { addView(ui.text(it, 13f, 400, R.color.muted)) }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val top = ui.row(mark, words).apply {
            gravity = Gravity.TOP
            // Its words are one TalkBack stop: what the strip says, then each press on its own.
            isFocusable = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
        val column = ui.column(top).apply {
            setPadding(ui.dp(12), ui.dp(10), ui.dp(4), ui.dp(if (presses.isEmpty()) 10 else 4))
            background = ui.surface(R.color.line_subtle, radius = 12)
        }
        if (presses.isNotEmpty()) column.addView(ui.row(*presses).apply { gravity = Gravity.END or Gravity.CENTER_VERTICAL })
        return column
    }

    private fun quiet(label: Int, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), Ui.Tone.QUIET, onClick).apply { setPadding(ui.dp(12), ui.dp(10), ui.dp(12), ui.dp(10)) }

    private fun bright(label: Int, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), Ui.Tone.PRIMARY, onClick).apply {
            setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(10))
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ui.dp(4)
                marginEnd = ui.dp(8)
                bottomMargin = ui.dp(6)
            }
        }

    private fun add(into: LinearLayout, view: View) {
        into.addView(view, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(6) })
    }

    // How long a job has run, in the largest unit that fits: "3m", "2h", as the board says ages.
    private fun elapsed(ms: Long): String {
        val minutes = (ms / 60_000).coerceAtLeast(0)
        val units = android.icu.text.MeasureFormat.getInstance(context.resources.configuration.locales[0], android.icu.text.MeasureFormat.FormatWidth.NARROW)
        return when {
            minutes < 60 -> units.format(android.icu.util.Measure(minutes, android.icu.util.MeasureUnit.MINUTE))
            else -> units.format(android.icu.util.Measure(minutes / 60, android.icu.util.MeasureUnit.HOUR))
        }
    }

    private companion object {
        /** The most of the screen the dock takes before it scrolls. */
        const val SHARE = 0.55f
    }
}
