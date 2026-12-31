package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.app.Activity
import android.content.res.ColorStateList
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.annotation.ColorRes
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.board.CardWords
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.EndingKind
import dev.intentic.app.core.FailureKind
import dev.intentic.app.core.PressGoes
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.SessionJob
import dev.intentic.app.core.SessionPress
import dev.intentic.app.core.SessionWatch
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.app.usage.Resets

/** What the dock's strips and its deck ask of the screen. */
interface DockHost : DeckHost {
    /** Carries the turn on where it stopped (Continue, Try again). */
    fun carryOn()

    /** Has the turn carry on by itself later: at [at], when the spent allowance is back, or asked for with none. [change]: it does already. */
    fun carryOnLater(at: Long?, change: Boolean)

    fun restore()

    fun stopJob(job: String)

    fun stopWatching(watch: String)

    /** Stops the turn under way: a subagent's, whose composer does not stand here to do it. */
    fun stopTurn()

    /** To the conversation whose subagent this one is. */
    fun openParent()

    /** The way out of a wall the same turn keeps hitting: the conversation carried into a new chat. */
    fun newChat()

    fun cancelEdit()

    /** Ends the reply being read aloud. */
    fun stopReading()
}

/** A message being edited: replaced, with [drops] - 1 below it, by the next send. */
data class Editing(val messageId: String, val drops: Int)

/**
 * What sits over the composer: the strips about the session, one line each (whose subagent it is, who asks to read it, an
 * edit under way, archived, a wall the turn keeps hitting, the turn's stop, what is booked for later, what was left running,
 * landed work no commit holds yet, a land under way or refused), over the [AskDeck] of everything waiting on the person, what
 * its last reply left for them, what is asked elsewhere and its work ready to land among them. For somebody whose access is
 * their [assistant] only, what is left is what they can answer: an edit, a turn to carry on, and the cards.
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
     * The strips and the land card, from the session's facts as they last came and its [card] on the board; nothing changes while they read the same.
     * [ships]: the reader may land here and stop what a turn left running (maintainer and up), so is offered it. [answers]:
     * they may speak in this chat, so are asked what its last reply left for them. [words]: the sandbox's own for landing.
     * [boxed]: the composer stands under it, as it does not for a subagent nobody asked to write to.
     */
    fun strips(facts: SessionFacts?, card: BoardCard?, live: Boolean, editing: Editing?, ships: Boolean, answers: Boolean, words: Vocabulary, boxed: Boolean = true) {
        val state = listOf(facts, card?.failureKind, live, editing, ships, answers, words, boxed)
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
        elsewhere = facts?.elsewhere?.takeIf { answers && !facts.archived }.orEmpty().filter { !assistant || it.above == true }.map { DeckItem.Elsewhere(it) }
        // The assistant's work lands by itself, or waits on somebody who may land it.
        land = if (!assistant && answers && facts != null && !facts.archived && !live && facts.status == "ready") {
            val by = if (ships) DeckItem.Lands.HERE else if (facts.landRequested == true) DeckItem.Lands.ASKED else DeckItem.Lands.ASKS
            DeckItem.Land(facts.diffFiles?.toInt(), (facts.diffInsertions ?: 0u).toInt(), (facts.diffDeletions ?: 0u).toInt(), facts.keptSeparate, words, by)
        } else null
        deal()
        if (facts == null) return
        if (!assistant) {
            parent(facts, live, answers, boxed, words)
            asked(facts.asksToRead.orEmpty())
        }
        if (facts.archived && !assistant) {
            add(strip(R.drawable.ic_session_archive, R.color.subtle, context.getString(R.string.chat_chat_pane_notices_archived),
                context.getString(R.string.chat_chat_pane_notices_archived_detail), quiet(R.string.ui_action_restore) { host.restore() }))
            return
        }
        if (live) return
        if (card?.failureKind == FailureKind.Privacy) unread(CardWords.failure(context, card)?.text)
        facts.wayOut?.let { wall ->
            val count = wall.repeats.toInt()
            val runner = wall.runner
            val said = when {
                runner != null -> context.getString(R.string.chat_way_out_runner, runner)
                wall.workspace && count >= 2 -> context.getString(R.string.chat_way_out_workspace_repeated, count.toString())
                wall.workspace -> context.getString(R.string.chat_way_out_workspace)
                else -> context.getString(R.string.chat_way_out_repeated, count.toString())
            }
            val again = quiet(R.string.chat_way_out_try_again) { host.carryOn() }
            if (assistant) add(strip(R.drawable.ic_status_warning, R.color.warning, said, null, again, lines = 3))
            // Moved off its runner on the web's page, where what goes along is said before it goes.
            else if (runner != null) add(strip(R.drawable.ic_status_warning, R.color.warning, said, null, again, bright(R.string.chat_chat_placement_menu_move_here) { host.openOnWeb() }, lines = 3))
            else add(strip(R.drawable.ic_status_warning, R.color.warning, said, null, again, bright(R.string.chat_way_out_new_conversation) { host.newChat() }, lines = 3))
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
            stopped(press, said)
        }
        if (assistant) {
            held(facts)?.let { add(whole(strip(R.drawable.ic_status_warning, R.color.warning, context.getString(it), null))) }
            return
        }
        going(facts.jobs.map(::going) + facts.watches.orEmpty().map(::going), ships)
        committing(facts, words)
        when (facts.status) {
            "landing" -> add(strip(null, R.color.link, context.getString(words.landing), null))
            "conflict" -> add(strip(R.drawable.ic_status_warning, R.color.warning, context.getString(R.string.agents_agent_status_land_conflict), null,
                quiet(R.string.agents_agent_status_see_what_blocked) { host.review() }))
        }
    }

    // Why the assistant's work has not reached the workspace, which its reader presses nothing for (`HomeChat.vue`).
    private fun held(facts: SessionFacts): Int? = when (facts.status) {
        "conflict" -> if (facts.editsInWay) R.string.home_held_your_edits else R.string.home_held_conflict
        "ready" -> if (AppState.snapshot.assistant?.lands == true) R.string.home_held_next_turn else R.string.home_held_for_maintainer
        else -> null
    }

    // The privacy shield turned the last turn away. The words for what it found, and letting this one conversation past it, are the web's.
    private fun unread(why: String?) {
        add(strip(R.drawable.glyph_shield, R.color.warning, context.getString(R.string.chat_chat_pane_notices_privacy_safety), why, onward(), lines = 2).apply { pressed { host.openOnWeb() } })
    }

    // How the turn ended, what carries it on if nobody presses, and the press that does it now: a quiet one while its
    // allowance is still spent, which sent now is refused again unless its provider gave the time wrong.
    private fun stopped(press: SessionPress, said: String) {
        val now = System.currentTimeMillis()
        val spent = press.reason == EndingKind.Limit
        val back = press.resetsAt?.toLong()?.takeIf { it > now }
        val goes = when (press.goes) {
            null -> null
            PressGoes.Time -> press.goesAt?.toLong()?.takeIf { it > now }?.let { context.getString(R.string.chat_turn_break_goes_at, ages.clock(it, now)) }
                ?: context.getString(R.string.chat_turn_break_goes_soon)
            PressGoes.Online -> context.getString(R.string.chat_turn_break_goes_when_online)
            PressGoes.Room -> context.getString(R.string.chat_turn_break_goes_when_room)
            PressGoes.Account -> context.getString(R.string.chat_turn_break_moving_now_another)
        }
        val until = when {
            goes != null || !spent -> null
            back != null -> context.getString(R.string.chat_turn_break_allowance_back, ages.clock(back, now))
            press.resetsAt == null -> context.getString(R.string.chat_turn_break_reset_unknown)
            else -> null
        }
        val go = if (back != null) quiet(R.string.chat_chat_continue_strip_try_now) { host.carryOn() } else bright(R.string.ui_action_continue) { host.carryOn() }
        val more = when {
            assistant -> null
            spent -> ui.iconButton(R.drawable.ic_chevron_down, context.getString(R.string.chat_chat_continue_strip_other_ways_on)) { ways(press, back) }.apply {
                setColorFilter(ui.color(R.color.muted))
                layoutParams = LayoutParams(ui.dp(40), ui.dp(48))
            }
            press.reason == EndingKind.Flagged -> ui.button(context.getString(R.string.chat_chat_continue_strip_other_model_title), Ui.Tier.BORING) { host.openOnWeb() }
            else -> null
        }
        val presses = if (press.reason == EndingKind.Flagged) listOfNotNull(more, go) else listOfNotNull(go, more)
        add(strip(R.drawable.ic_status_stopped, R.color.subtle, if (until == null) said else "$said · $until", goes, *presses.toTypedArray(), lines = 2))
    }

    // Every way on but the press itself: when it goes by itself, or another account, which only the web moves it to.
    private fun ways(press: SessionPress, back: Long?) {
        PickSheet(ui.context as Activity, ui, context.getString(R.string.chat_chat_continue_strip_other_ways_on)).fill { sheet ->
            val booked = press.goes == PressGoes.Time
            fun way(label: String, icon: Int, go: () -> Unit) = sheet.row(label, icon = icon) {
                sheet.dismiss()
                go()
            }
            if (back != null && !booked) {
                val at = back + Resets.GRACE
                way(context.getString(R.string.chat_composer_intent_continue_at, ages.clock(at, System.currentTimeMillis())), R.drawable.ic_clock) { host.carryOnLater(at, change = false) }
            }
            way(context.getString(if (booked) R.string.chat_send_later_reschedule else R.string.chat_send_later_title), R.drawable.ic_clock) { host.carryOnLater(null, booked) }
            way(context.getString(R.string.chat_chat_continue_strip_other_accounts), R.drawable.ic_users) { host.openOnWeb() }
        }.show()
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

    /** What is picked so far on the card [requestId], a question's. */
    fun picked(requestId: String) = deck.picked(requestId)

    /** The composer's words changed. */
    fun noted() = deck.noted()

    /** Folds the deck to its head, as asking to see where a card was made asks for the transcript. */
    fun fold() = deck.fold(true)

    // Whose subagent this is, and the way back there. Its parent writes to it, so the box waits behind a press ([boxed] once
    // it stands), and the turn is stopped here meanwhile.
    private fun parent(facts: SessionFacts, live: Boolean, drives: Boolean, boxed: Boolean, words: Vocabulary) {
        val parent = facts.parent ?: return
        val title = parent.title ?: context.getString(words.untitledAgent)
        val presses = if (boxed || !drives) emptyList() else listOfNotNull(
            quiet(R.string.ui_action_stop) { host.stopTurn() }.takeIf { live },
            quiet(R.string.chat_chat_subagent_bar_write) { host.writeAnswer() },
        )
        add(strip(R.drawable.ic_back, R.color.muted, title, null, *presses.toTypedArray()).apply {
            pressed(context.getString(R.string.chat_chat_subagent_bar_back_to, title)) { host.openParent() }
        })
    }

    // Who asked to read this private conversation, answered on the web's page.
    private fun asked(names: List<String>) {
        val first = names.firstOrNull() ?: return
        val more = if (names.size > 1) "+${names.size - 1}" else null
        add(strip(R.drawable.ic_lock, R.color.warning, context.getString(R.string.chat_seal_asks_asks, first), more, onward()).apply { pressed { host.openOnWeb() } })
    }

    // Its landed files that no commit holds yet, committed on the web's page, which writes the message.
    private fun committing(facts: SessionFacts, words: Vocabulary) {
        val files = facts.uncommitted?.toInt() ?: 0
        if (files == 0 || facts.status == "ready" || facts.status == "landing") return
        add(strip(R.drawable.ic_status_landed, R.color.success, context.getString(words.landed),
            context.resources.getQuantityString(R.plurals.chat_chat_land_strip_files, files, files.toString()), bright(R.string.chat_chat_ship_strip_commit) { host.openOnWeb() }))
    }

    /**
     * What goes on by itself: a command a turn left running, or a watch it armed. [short]: its state where a line has little
     * room for it, a server's port before anything. [preview]: where what it serves is seen.
     */
    private class Going(val label: String, val state: String, val waits: Boolean, val preview: String?, val short: String = state, val stop: (() -> Unit)?)

    private fun going(job: SessionJob): Going {
        val now = System.currentTimeMillis()
        val ran = elapsed(now - job.startedAt.toLong())
        val waiting = job.waitingSince
        val wakes = job.wakesUntil
        val ports = job.ports.orEmpty().joinToString(", ") { ":$it" }
        val stopping = job.stopping == true
        val state = when {
            stopping -> context.getString(R.string.chat_chat_left_running_stopping)
            waiting != null -> context.getString(R.string.chat_chat_left_running_at_prompt, elapsed(now - waiting.toLong()), job.program.orEmpty())
            job.handed == true && ports.isEmpty() -> context.getString(R.string.chat_chat_left_running_served_nowhere, ran)
            job.handed == true -> context.getString(R.string.chat_chat_left_running_served_on, ports, ran)
            wakes != null -> context.getString(R.string.chat_chat_left_running_wakes_on_exit, ran, elapsed(wakes.toLong() - now))
            else -> context.getString(R.string.chat_chat_left_running_running, ran)
        }
        val short = if (job.preview != null) "$ports · $ran" else state
        return Going(job.label, state, waiting != null, job.preview, short, { host.stopJob(job.id) }.takeUnless { stopping })
    }

    private fun going(watch: SessionWatch): Going {
        val left = elapsed(watch.deadlineAt.toLong() - System.currentTimeMillis())
        val state = if (watch.once) context.getString(R.string.chat_chat_left_running_time_line, left)
        else context.getString(R.string.chat_chat_left_running_watch_line, elapsed(watch.intervalSeconds.toLong() * 1000, seconds = true), left)
        return Going(watch.note, state, waits = false, preview = null, stop = { host.stopWatching(watch.id) })
    }

    // One strip however many there are, or they would stand between the reader and the box. Several open into a sheet, each
    // with its presses.
    private fun going(all: List<Going>, ships: Boolean) {
        val waits = all.firstOrNull { it.waits }
        val tint = if (waits != null) R.color.warning else R.color.subtle
        if (all.size == 1) {
            val one = all.single()
            add(strip(R.drawable.ic_status_awaiting, tint, one.label, one.short, *presses(one, ships).toTypedArray()))
        } else if (all.isNotEmpty()) {
            // The one waiting for input is the one to know of before opening the list.
            val detail = waits?.let { "${it.label} · ${it.state}" } ?: all.joinToString(", ") { it.label }
            add(strip(R.drawable.ic_status_awaiting, tint, "${context.getString(R.string.chat_chat_left_running_title)} · ${all.size}", detail, onward()).apply { pressed { list(all, ships) } })
        }
    }

    private fun presses(one: Going, ships: Boolean, done: () -> Unit = {}): List<View> = listOfNotNull(
        one.preview?.let { route ->
            ui.iconButton(R.drawable.glyph_eye, "${context.getString(R.string.chat_chat_left_running_open_in_preview)}, ${one.label}") { done(); host.openWeb(route) }.apply {
                setImageDrawable(ui.icon(R.drawable.glyph_eye, R.color.muted))
                scaleType = ImageView.ScaleType.FIT_CENTER
                setPadding(ui.dp(15), ui.dp(15), ui.dp(15), ui.dp(15))
            }
        },
        one.stop?.takeIf { ships }?.let { stop ->
            quiet(R.string.ui_action_stop) { done(); stop() }.apply { contentDescription = "${context.getString(R.string.ui_action_stop)}, ${one.label}" }
        },
    )

    private fun list(all: List<Going>, ships: Boolean) {
        val sheet = Sheet(ui.context as Activity, context.getString(R.string.chat_chat_left_running_title))
        for (one in all) {
            val words = ui.column(ui.text(one.label, Ui.Type.ITEM), ui.text(one.state, Ui.Type.META, if (one.waits) R.color.warning else R.color.subtle)).apply {
                layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
            }
            sheet.add(ui.row(words, *presses(one, ships, sheet::dismiss).toTypedArray()).apply {
                minimumHeight = ui.dp(56)
                setPadding(ui.dp(20), ui.dp(4), ui.dp(10), ui.dp(4))
            })
        }
        sheet.show()
    }

    // The › of a strip that opens something.
    private fun onward(): View = ImageView(context).apply {
        setImageDrawable(ui.icon(R.drawable.ic_chevron_right, R.color.subtle))
        layoutParams = LayoutParams(ui.dp(16), ui.dp(16)).apply { marginEnd = ui.dp(8) }
    }

    private fun View.pressed(says: String? = null, onClick: () -> Unit) {
        foreground = ui.ripple()
        isClickable = true
        isFocusable = true
        contentDescription = says
        setOnClickListener { onClick() }
    }

    /**
     * One line of the dock: a glyph (a spinner when null), what it says with its detail after it in the muted ink, cut
     * to the line, and its presses at the end; in more [lines], for a sentence that has to be read whole, the detail has its own.
     */
    private fun strip(icon: Int?, @ColorRes tint: Int, title: CharSequence, detail: CharSequence?, vararg presses: View, lines: Int = 1): View {
        val mark: View = if (icon == null) ProgressBar(context, null, android.R.attr.progressBarStyleSmall).apply {
            isIndeterminate = true
            indeterminateTintList = ColorStateList.valueOf(ui.color(tint))
        } else ImageView(context).apply { setImageDrawable(ui.icon(icon, tint)) }
        mark.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        mark.layoutParams = LayoutParams(ui.dp(16), ui.dp(16)).apply { marginEnd = ui.dp(10) }
        val line = SpannableStringBuilder(title)
        detail?.let {
            line.append(if (lines == 1) "  " else "\n")
            val start = line.length
            line.append(it)
            line.setSpan(ForegroundColorSpan(ui.color(R.color.muted)), start, line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        // Its words are one TalkBack stop, whole however the line cuts them; then each press on its own.
        val words = ui.text(line, Ui.Type.ITEM).apply {
            maxLines = lines
            ellipsize = TextUtils.TruncateAt.END
            contentDescription = line.toString()
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        // Two presses in words leave the line none of its own: they stand under it.
        val under = presses.count { it is TextView } > 1
        val row = (if (under) ui.row(mark, words) else ui.row(mark, words, *presses)).apply {
            minimumHeight = ui.dp(if (under) 40 else 48)
            val rim = if (lines > 1) ui.dp(8) else 0
            setPadding(ui.dp(14), rim, ui.dp(if (under) 14 else 4), if (under) 0 else rim)
        }
        val box = if (under) ui.column(row, ui.row(*presses).apply {
            gravity = Gravity.END
            setPadding(0, 0, ui.dp(6), ui.dp(2))
        }) else row
        box.background = ui.surface(R.color.line_subtle, radius = 14)
        return box
    }

    // A sentence with no press to give its room to, on as many lines as it takes.
    private fun whole(strip: View): View = strip.apply {
        setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(10))
        ((this as ViewGroup).getChildAt(1) as TextView).maxLines = 4
    }

    private fun quiet(label: Int, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), Ui.Tier.QUIET, onClick = onClick).apply { setPadding(ui.dp(10), 0, ui.dp(10), 0) }

    private fun bright(label: Int, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), Ui.Tier.ACCENT, onClick = onClick).apply {
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
                marginStart = ui.dp(8)
                marginEnd = ui.dp(4)
            }
        }

    private fun add(view: View) {
        strips.addView(view, spaced())
    }

    private fun spaced() = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(6) }

    // How long a job has run, in the largest unit that fits: "3m", "2h", as the board says ages; under a minute in [seconds]
    // where the span is a setting, which does not move on.
    private fun elapsed(ms: Long, seconds: Boolean = false): String {
        val minutes = (ms / 60_000).coerceAtLeast(0)
        val units = android.icu.text.MeasureFormat.getInstance(context.resources.configuration.locales[0], android.icu.text.MeasureFormat.FormatWidth.NARROW)
        return when {
            seconds && minutes == 0L -> units.format(android.icu.util.Measure(ms / 1000, android.icu.util.MeasureUnit.SECOND))
            minutes < 60 -> units.format(android.icu.util.Measure(minutes, android.icu.util.MeasureUnit.MINUTE))
            else -> units.format(android.icu.util.Measure(minutes / 60, android.icu.util.MeasureUnit.HOUR))
        }
    }
}
