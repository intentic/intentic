package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.app.Activity
import android.content.res.ColorStateList
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.annotation.ColorRes
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.EndingKind
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.SessionJob
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars

/** What the dock's strips and its deck ask of the screen. */
interface DockHost : DeckHost {
    /** Carries the turn on where it stopped (Continue, Try again). */
    fun carryOn()

    /** Sends what is booked in the chat now, ahead of its time. */
    fun sendBooked()

    fun restore()

    fun stopJob(job: String)

    /** The way out of a wall the same turn keeps hitting: the conversation carried into a new chat. */
    fun newChat()

    fun cancelEdit()

    /** Ends the reply being read aloud. */
    fun stopReading()
}

/** A message being edited: replaced, with [drops] - 1 below it, by the next send. */
data class Editing(val messageId: String, val drops: Int)

/**
 * What sits over the composer: the strips about the session, one line each (an edit under way, archived, a wall the
 * turn keeps hitting, the turn's stop, what is booked for later, jobs left running, a land under way or refused), over the [AskDeck] of
 * everything waiting on the person, what its last reply left for them, what is asked elsewhere and its work ready to land among them. For somebody whose access is their [assistant]
 * only, what is left is what they can answer: an edit, a turn to carry on, and the cards.
 */
@SuppressLint("ViewConstructor")
class AskDock(private val ui: Ui, private val host: DockHost, private val assistant: Boolean = false) : LinearLayout(ui.context) {
    private val context = ui.context
    private val ages = AgeText(context)
    private val strips = ui.column()
    // Apart from the session's strips, which are made again with every fact: a voice reading aloud is this phone's.
    private val aloud = ui.column()
    private val deck = AskDeck(ui, host)
    private var shownStrips: Any? = null
    private var asks: List<DeckItem.Ask> = emptyList()
    private var land: DeckItem.Land? = null
    private var left: DeckItem.Left? = null
    private var elsewhere: List<DeckItem.Elsewhere> = emptyList()

    init {
        orientation = VERTICAL
        addView(aloud)
        addView(strips)
        addView(deck, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        // The mock's `.deck`: 10 in from the screen's sides; the composer's own padding is the gap below.
        setPadding(ui.dp(10), 0, ui.dp(10), 0)
        padForBars(top = false, bottom = false)
    }

    /** A reply is being read aloud, or no longer: the strip that says so ends it, wherever the reader has scrolled to. */
    fun reading(on: Boolean) {
        aloud.removeAllViews()
        if (on) aloud.addView(strip(R.drawable.ic_msg_speak, R.color.link, context.getString(R.string.chat_read_aloud_reading), null,
            quiet(R.string.ui_action_stop) { host.stopReading() }), spaced())
    }

    /**
     * The strips and the land card, from the session's facts as they last came; nothing changes while they read the same.
     * [ships]: the reader may land here and stop what a turn left running (maintainer and up), so is offered it. [answers]:
     * they may speak in this chat, so are asked what its last reply left for them. [words]: the sandbox's own for landing.
     */
    fun strips(facts: SessionFacts?, live: Boolean, editing: Editing?, ships: Boolean, answers: Boolean, words: Vocabulary) {
        val state = listOf(facts, live, editing, ships, answers, words)
        if (state == shownStrips) return
        shownStrips = state
        strips.removeAllViews()
        editing?.let { edit ->
            val detail = if (edit.drops > 1) context.getString(R.string.chat_chat_pane_below_replaced_send, (edit.drops - 1).toString())
            else context.getString(R.string.chat_chat_pane_replaced_send)
            add(strip(R.drawable.ic_msg_edit, R.color.link, context.getString(R.string.chat_chat_pane_editing_message), detail,
                quiet(R.string.chat_chat_pane_cancel_edit) { host.cancelEdit() }))
        }
        left = facts?.left?.takeIf { answers && !facts.archived && !live }?.let { DeckItem.Left(it, facts.secrets) }
        // An assistant's reader has no other conversation to answer in.
        elsewhere = facts?.elsewhere?.takeIf { answers && !assistant && !facts.archived }.orEmpty().map { DeckItem.Elsewhere(it) }
        // The assistant's work lands by itself, or waits on somebody who may land it.
        land = if (!assistant && ships && facts != null && !facts.archived && !live && facts.status == "ready") {
            DeckItem.Land(facts.diffFiles?.toInt(), (facts.diffInsertions ?: 0u).toInt(), (facts.diffDeletions ?: 0u).toInt(), facts.keptSeparate, words)
        } else null
        deal()
        if (facts == null) return
        if (facts.archived && !assistant) {
            add(strip(R.drawable.ic_session_archive, R.color.subtle, context.getString(R.string.chat_chat_pane_notices_archived),
                context.getString(R.string.chat_chat_pane_notices_archived_detail), quiet(R.string.ui_action_restore) { host.restore() }))
            return
        }
        if (live) return
        facts.booked?.let {
            add(strip(R.drawable.ic_clock, R.color.subtle, context.getString(R.string.chat_chat_held_scheduled), ages.booked(it, System.currentTimeMillis()),
                quiet(R.string.chat_chat_queue_send_now) { host.sendBooked() }))
        }
        facts.wayOut?.let { wall ->
            val count = wall.repeats.toInt()
            val said = when {
                wall.workspace && count >= 2 -> context.getString(R.string.chat_way_out_workspace_repeated, count.toString())
                wall.workspace -> context.getString(R.string.chat_way_out_workspace)
                else -> context.getString(R.string.chat_way_out_repeated, count.toString())
            }
            val again = quiet(R.string.chat_way_out_try_again) { host.carryOn() }
            if (assistant) add(strip(R.drawable.ic_status_warning, R.color.warning, said, null, again))
            else add(strip(R.drawable.ic_status_warning, R.color.warning, said, null, again, bright(R.string.chat_way_out_new_conversation) { host.newChat() }))
        } ?: facts.press?.let { press ->
            val said = context.getString(
                when (press.reason) {
                    EndingKind.Limit -> if (press.ran) R.string.chat_turn_break_limit_status_kept else R.string.chat_turn_break_limit_status_refused
                    EndingKind.Outage -> R.string.chat_turn_break_outage_status
                    EndingKind.Offline -> R.string.chat_turn_break_offline_status
                    EndingKind.Flagged -> if (press.ran) R.string.chat_turn_break_flagged_status_kept else R.string.chat_turn_break_flagged_status
                    EndingKind.Stopped -> R.string.chat_turn_break_stopped_status
                },
            )
            add(strip(R.drawable.ic_status_stopped, R.color.subtle, said, null, bright(R.string.ui_action_continue) { host.carryOn() }))
        }
        if (assistant) return
        jobs(facts.jobs, ships)
        when (facts.status) {
            "landing" -> add(strip(null, R.color.link, context.getString(words.landing), null))
            "conflict" -> add(strip(R.drawable.ic_status_warning, R.color.warning, context.getString(R.string.agents_agent_status_land_conflict), null,
                quiet(R.string.agents_agent_status_see_what_blocked) { host.review() }))
        }
    }

    /** A keyboard leaves next to no height ([LowColumn]): of all that waits, only the words of the card on top stay over the box. */
    fun low(on: Boolean) {
        aloud.visibility = if (on) GONE else VISIBLE
        strips.visibility = aloud.visibility
        deck.low(on)
    }

    /** The cards waiting, oldest first; [secrets]: their answers may be the values of secrets. */
    fun asks(list: List<AskCard>, secrets: Boolean) {
        val now = list.map { DeckItem.Ask(it, secrets) }
        if (now == asks) return
        asks = now
        deal()
    }

    private fun deal() = deck.items(DeckItem.inOrder(asks, left, elsewhere, land))

    /** From a card's stub in the transcript: opens the deck on it. */
    fun answer(requestId: String) = deck.show(requestId)

    /** The card [requestId] was answered in the composer's words. */
    fun took(requestId: String) = deck.took(requestId)

    /** The composer's words changed. */
    fun noted() = deck.noted()

    /** Folds the deck to its head, as asking to see where a card was made asks for the transcript. */
    fun fold() = deck.fold(true)

    // What a turn left running: one strip however many there are, or they would stand between the reader and the box.
    // Several open into a sheet, each with its press to end it.
    private fun jobs(jobs: List<SessionJob>, ships: Boolean) {
        val now = System.currentTimeMillis()
        val waits = jobs.any { it.waitingSince != null }
        val tint = if (waits) R.color.warning else R.color.subtle
        if (jobs.size == 1) {
            val job = jobs.single()
            val stop = if (ships) arrayOf<View>(quiet(R.string.ui_action_stop) { host.stopJob(job.id) }) else emptyArray()
            add(strip(R.drawable.ic_status_awaiting, tint, job.label, state(job, now), *stop))
        } else if (jobs.isNotEmpty()) {
            val said = context.resources.getQuantityString(R.plurals.chat_chat_jobs_readout_running, jobs.size, jobs.size.toString())
            // The one waiting for input is the one to know of before opening the list.
            val detail = jobs.firstOrNull { it.waitingSince != null }?.let { "${it.label} · ${state(it, now)}" } ?: jobs.joinToString(", ") { it.label }
            val open = ImageView(context).apply {
                setImageDrawable(ui.icon(R.drawable.ic_chevron_right, R.color.subtle))
                layoutParams = LayoutParams(ui.dp(16), ui.dp(16)).apply { marginEnd = ui.dp(8) }
            }
            add(strip(R.drawable.ic_status_awaiting, tint, said, detail, open).apply {
                foreground = ui.ripple()
                isClickable = true
                isFocusable = true
                setOnClickListener { list(jobs, ships) }
            })
        }
    }

    private fun list(jobs: List<SessionJob>, ships: Boolean) {
        val sheet = Sheet(ui.context as Activity, context.getString(R.string.chat_chat_left_running_title))
        val now = System.currentTimeMillis()
        for (job in jobs) {
            val words = ui.column(ui.text(job.label, Ui.Type.ITEM), ui.text(state(job, now), Ui.Type.META, if (job.waitingSince != null) R.color.warning else R.color.subtle)).apply {
                layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
            }
            val row = ui.row(words).apply {
                minimumHeight = ui.dp(56)
                setPadding(ui.dp(20), ui.dp(4), ui.dp(10), ui.dp(4))
            }
            if (ships) row.addView(quiet(R.string.ui_action_stop) {
                sheet.dismiss()
                host.stopJob(job.id)
            }.apply { contentDescription = "${context.getString(R.string.ui_action_stop)}, ${job.label}" })
            sheet.add(row)
        }
        sheet.show()
    }

    private fun state(job: SessionJob, now: Long): String {
        val waiting = job.waitingSince ?: return context.getString(R.string.chat_chat_left_running_running, elapsed(now - job.startedAt.toLong()))
        return context.getString(R.string.chat_chat_left_running_at_prompt, elapsed(now - waiting.toLong()), job.program.orEmpty())
    }

    /**
     * One line of the dock: a glyph (a spinner when null), what it says with its detail after it in the muted ink, cut
     * to the line, and its presses at the end.
     */
    private fun strip(icon: Int?, @ColorRes tint: Int, title: CharSequence, detail: CharSequence?, vararg presses: View): View {
        val mark: View = if (icon == null) ProgressBar(context, null, android.R.attr.progressBarStyleSmall).apply {
            isIndeterminate = true
            indeterminateTintList = ColorStateList.valueOf(ui.color(tint))
        } else ImageView(context).apply { setImageDrawable(ui.icon(icon, tint)) }
        mark.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        mark.layoutParams = LayoutParams(ui.dp(16), ui.dp(16)).apply { marginEnd = ui.dp(10) }
        val line = SpannableStringBuilder(title)
        detail?.let {
            line.append("  ")
            val start = line.length
            line.append(it)
            line.setSpan(ForegroundColorSpan(ui.color(R.color.muted)), start, line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        // Its words are one TalkBack stop, whole however the line cuts them; then each press on its own.
        val words = ui.text(line, Ui.Type.ITEM).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            contentDescription = line.toString()
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        return ui.row(mark, words, *presses).apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(14), 0, ui.dp(4), 0)
            background = ui.surface(R.color.line_subtle, radius = 14)
        }
    }

    private fun quiet(label: Int, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), Ui.Tier.QUIET, onClick = onClick).apply { setPadding(ui.dp(10), 0, ui.dp(10), 0) }

    private fun bright(label: Int, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), Ui.Tier.ACCENT, onClick = onClick).apply {
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(4) }
        }

    private fun add(view: View) {
        strips.addView(view, spaced())
    }

    private fun spaced() = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(6) }

    // How long a job has run, in the largest unit that fits: "3m", "2h", as the board says ages.
    private fun elapsed(ms: Long): String {
        val minutes = (ms / 60_000).coerceAtLeast(0)
        val units = android.icu.text.MeasureFormat.getInstance(context.resources.configuration.locales[0], android.icu.text.MeasureFormat.FormatWidth.NARROW)
        return when {
            minutes < 60 -> units.format(android.icu.util.Measure(minutes, android.icu.util.MeasureUnit.MINUTE))
            else -> units.format(android.icu.util.Measure(minutes / 60, android.icu.util.MeasureUnit.HOUR))
        }
    }
}
