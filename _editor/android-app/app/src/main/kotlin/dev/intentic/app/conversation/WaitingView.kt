package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.core.graphics.ColorUtils
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.core.WaitingFrom
import dev.intentic.app.core.WaitingMessage
import dev.intentic.app.core.WaitingWhy
import dev.intentic.app.core.WaitingWords
import dev.intentic.app.ui.Flow
import dev.intentic.app.ui.Ui

/** What the messages that wait ask of the screen. */
interface WaitingHost {
    /** Sends [ids] now, whatever they wait for. */
    fun sendWaiting(ids: List<String>)

    /** A person's words back into the box, to change and send again; anything else is let go. */
    fun takeBack(message: WaitingMessage)

    /** Asks when [group] is to go, and books it for then. */
    fun bookWaiting(group: WaitingWords)

    /** Books [ids] for when the spent allowance they would go on is back, at [at]. */
    fun bookReopen(ids: List<String>, at: Long)

    fun connectModel()

    fun openAgent(agent: String)
}

/**
 * What waits at the end of a conversation, under its rows (the web's `ChatFoot.vue`): the messages no turn has taken yet,
 * in the order they go, dashed where a sent one is filled, and under each what it waits for with its presses.
 */
@SuppressLint("ViewConstructor")
class WaitingView(private val ui: Ui, private val host: WaitingHost) : LinearLayout(ui.context) {
    private val context = ui.context
    private val ages = AgeText(context)
    private val main = Handler(Looper.getMainLooper())
    private var shown = Triple(emptyList<WaitingWords>(), null as Long?, false)
    // The lines that say when, each with what it says now: they count down.
    private val lines = ArrayList<() -> Unit>()
    private val tick = object : Runnable {
        override fun run() {
            lines.forEach { it() }
            if (lines.isNotEmpty()) main.postDelayed(this, EVERY)
        }
    }

    init {
        orientation = VERTICAL
        val side = ui.dp(TranscriptAdapter.SIDE.toInt())
        setPadding(side, ui.dp(12), side, ui.dp(4))
    }

    fun shows(groups: List<WaitingWords>, reopens: Long?, parked: Boolean): Boolean = shown == Triple(groups, reopens, parked)

    /**
     * [reopens]: when the allowance a message sent now would go on is back, while it is spent. [parked]: the turn waits for an
     * answer, and takes no words before it.
     */
    fun show(groups: List<WaitingWords>, reopens: Long?, parked: Boolean) {
        shown = Triple(groups, reopens, parked)
        lines.clear()
        removeAllViews()
        groups.forEach { add(it, reopens, parked) }
        count()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        count()
    }

    override fun onDetachedFromWindow() {
        main.removeCallbacks(tick)
        super.onDetachedFromWindow()
    }

    private fun count() {
        main.removeCallbacks(tick)
        if (isAttachedToWindow) tick.run() else lines.forEach { it() }
    }

    private fun add(group: WaitingWords, reopens: Long?, parked: Boolean) {
        val goesOn = group.messages.all { it.continues }
        // A Continue booked for later is no words: only its line, which says the conversation goes on then.
        if (group.why != WaitingWhy.Booked || !goesOn) group.messages.forEach(::add)
        val ids = group.messages.map { it.id }
        val now = { quiet(R.string.chat_chat_queue_send_now) { host.sendWaiting(ids) } }
        when (group.why) {
            WaitingWhy.Unsent -> line(R.drawable.ic_clock, now()) { mark(R.string.chat_chat_message_view_waiting_to_send, R.color.muted).also { said -> group.at?.let { at -> said.dot(sends(group, at.toLong(), goesOn)) } } }
            WaitingWhy.Booked -> booked(group, ids, goesOn, parked)
            WaitingWhy.Free -> line(R.drawable.ic_clock, now()) { words(R.string.chat_chat_queue_goes_when_free) }
            WaitingWhy.Turn -> line(R.drawable.ic_clock) { words(R.string.chat_chat_queue_goes_after_turn) }
            WaitingWhy.Answer -> line(R.drawable.ic_clock) { words(R.string.chat_chat_queue_goes_after_answer) }
            WaitingWhy.Held -> line(R.drawable.ic_clock) { words(R.string.chat_chat_queue_goes_with_held_turn, group.at?.let { ages.clock(it.toLong(), System.currentTimeMillis()) }.orEmpty()) }
            else -> held(group, ids, reopens)
        }
    }

    private fun booked(group: WaitingWords, ids: List<String>, goesOn: Boolean, parked: Boolean) {
        val change = quiet(R.string.chat_chat_held_change) { host.bookWaiting(group) }
        val presses = if (goesOn) arrayOf(quiet(R.string.chat_chat_held_take_back) { host.takeBack(group.messages.first()) }, change, quiet(R.string.chat_chat_held_continue_now) { host.sendWaiting(ids) })
        else arrayOf(change, quiet(if (parked) R.string.chat_chat_held_send_next else R.string.chat_chat_queue_send_now) { host.sendWaiting(ids) })
        val after = group.after
        val title = group.afterTitle
        val said = {
            mark(R.string.chat_chat_held_scheduled, R.color.muted).dot(
                when {
                    after == null -> group.at?.let { sends(group, it.toLong(), goesOn) } ?: words(R.string.chat_chat_held_sends_shortly)
                    title == null -> SpannableStringBuilder(words(R.string.chat_chat_held_waits_for_gone)).tinted(R.color.warning)
                    else -> words(if (group.turn) R.string.chat_chat_held_sends_after_turn else R.string.chat_chat_held_sends_after, ages.other(title))
                },
            )
        }
        // The agent it waits for, a press away.
        line(R.drawable.ic_clock, *presses, open = { if (after != null && title != null) host.openAgent(after) }.takeIf { after != null && title != null }, said = said)
    }

    // What a Stop or a refusal holds until a person sends it. With the allowance spent until [reopens], sent now it would only be
    // refused again: the press to look at books it for then.
    private fun held(group: WaitingWords, ids: List<String>, reopens: Long?) {
        val trial = group.why == WaitingWhy.Trial
        val again = when (group.why) {
            WaitingWhy.Stopped -> R.string.chat_chat_queue_send_now
            WaitingWhy.Memory, WaitingWhy.Disk -> R.string.chat_chat_held_send_anyway
            else -> R.string.agents_words_send_again
        }
        val presses = listOfNotNull(
            quiet(R.string.chat_send_later_title) { host.bookWaiting(group) },
            button(again, if (reopens == null && !trial) Ui.Tier.ACCENT else Ui.Tier.QUIET) { host.sendWaiting(ids) },
            if (trial) button(R.string.chat_words_connect_a_model, Ui.Tier.ACCENT) { host.connectModel() } else null,
            reopens?.takeUnless { trial }?.let { at -> ui.button(words(R.string.chat_chat_held_send_at, ages.clock(at, System.currentTimeMillis())), Ui.Tier.ACCENT) { host.bookReopen(ids, at) } },
        )
        val stopped = group.why == WaitingWhy.Stopped
        line(R.drawable.ic_pause, *presses.toTypedArray(), tint = if (stopped) R.color.muted else R.color.warning) {
            mark(R.string.chat_chat_held_not_sent, if (stopped) R.color.muted else R.color.warning).dot(
                words(
                    when (group.why) {
                        WaitingWhy.Stopped -> R.string.chat_chat_held_stopped
                        WaitingWhy.Memory -> R.string.chat_chat_held_memory_low
                        WaitingWhy.Trial -> R.string.chat_chat_held_trial_refused
                        else -> R.string.chat_chat_held_refused
                    },
                ),
            )
        }
    }

    // "sends in 40m", and from an hour and a half on the clock it goes at first, which reads better than a countdown.
    private fun sends(group: WaitingWords, at: Long, goesOn: Boolean): String {
        val now = System.currentTimeMillis()
        val wait = ages.elapsed(((at - now) / 60_000 * 60).coerceAtLeast(60))
        return when (Wait.of(at, now)) {
            Wait.SHORTLY -> words(if (goesOn) R.string.chat_chat_held_continues_shortly else R.string.chat_chat_held_sends_shortly)
            Wait.NEAR -> words(if (goesOn) R.string.chat_chat_held_continues_in else R.string.chat_chat_held_sends_in, wait)
            Wait.FAR -> words(if (goesOn) R.string.chat_chat_held_continues_at_clock else R.string.chat_chat_held_sends_at_clock, ages.clock(at, now), wait)
        }
    }

    // One message, dashed: the prompt it would have been, its press where a thumb is.
    private fun add(message: WaitingMessage) {
        val own = message.from == WaitingFrom.Person && !message.continues
        val from = when (message.from) {
            WaitingFrom.Sandbox -> R.string.chat_chat_queue_from_sandbox
            WaitingFrom.Agent -> R.string.chat_chat_queue_from_agent
            WaitingFrom.Person -> null
        }
        from?.let { addView(ui.text(words(it), Ui.Type.META, R.color.subtle), LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.END }) }
        val room = (context.resources.displayMetrics.widthPixels * SHARE).toInt() - ui.dp(14) - ui.dp(DOOR)
        val said = ui.column()
        val text = if (message.continues) words(R.string.chat_chat_queue_continuation) else message.text
        if (text.isNotBlank()) said.addView(ui.text(text, Ui.Type.BODY, R.color.muted).apply {
            maxWidth = room
            maxLines = LINES
            ellipsize = TextUtils.TruncateAt.END
        })
        if (message.files.isNotEmpty()) said.addView(ui.text(message.files.joinToString(", ") { it.substringAfterLast('/') }, Ui.Type.META, R.color.subtle).apply {
            maxWidth = room
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setCompoundDrawablesRelative(ui.icon(R.drawable.glyph_file, R.color.subtle).apply { setBounds(0, 0, ui.dp(12), ui.dp(12)) }, null, null, null)
            compoundDrawablePadding = ui.dp(4)
        })
        val door = ui.iconButton(if (own) R.drawable.ic_board_pencil else R.drawable.ic_board_close, words(if (own) R.string.chat_chat_queue_edit_label else R.string.chat_chat_queue_remove_label)) { host.takeBack(message) }.apply {
            val inset = (ui.dp(DOOR) - ui.dp(16)) / 2
            setPadding(inset, inset, inset, inset)
            setColorFilter(ui.color(R.color.subtle))
        }
        val bubble = ui.row(said).apply {
            addView(door, LayoutParams(ui.dp(DOOR), ui.dp(DOOR)))
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = ui.dp(DOOR)
            background = dashed()
            setPadding(ui.dp(14), 0, 0, 0)
            said.setPadding(0, ui.dp(9), 0, ui.dp(9))
        }
        addView(bubble, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            gravity = Gravity.END
            bottomMargin = ui.dp(4)
        })
    }

    // A sent prompt's shape, its fill thin and its edge dashed: the one mark that it has not gone out.
    private fun dashed() = GradientDrawable().apply {
        setColor(ColorUtils.setAlphaComponent(ui.color(R.color.bubble), 0x66))
        setStroke(ui.dp(1), ui.color(R.color.line_strong), ui.px(4f), ui.px(3f))
        val round = ui.px(RowView.BUBBLE_RADIUS)
        val tight = ui.px(RowView.BUBBLE_TIGHT)
        cornerRadii = if (layoutDirection == View.LAYOUT_DIRECTION_RTL) floatArrayOf(tight, tight, round, round, round, round, round, round) else floatArrayOf(round, round, tight, tight, round, round, round, round)
    }

    // The line under what waits: what for, then its presses, together on the next where they do not fit beside it.
    private fun line(icon: Int, vararg presses: View, @ColorRes tint: Int = R.color.subtle, open: (() -> Unit)? = null, said: () -> CharSequence) {
        val words = ui.text("", Ui.Type.META, R.color.subtle).apply {
            setCompoundDrawablesRelative(ui.icon(icon, tint).apply { setBounds(0, 0, ui.dp(13), ui.dp(13)) }, null, null, null)
            compoundDrawablePadding = ui.dp(6)
            gravity = Gravity.CENTER_VERTICAL
            minHeight = ui.dp(if (open == null) 28 else 48)
            if (open != null) {
                background = ui.press(null, Ui.BUTTON_RADIUS, insetY = 8)
                setPadding(ui.dp(6), 0, ui.dp(6), 0)
                setOnClickListener { open() }
            }
        }
        lines.add { said().let { if (!TextUtils.equals(words.text, it)) words.text = it } }
        addView(Flow(ui, listOfNotNull(words, presses.takeIf { it.isNotEmpty() }?.let { Flow(ui, it.asList(), end = true) }), end = true), LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { bottomMargin = ui.dp(6) })
    }

    private fun mark(id: Int, @ColorRes ink: Int) = SpannableStringBuilder(words(id)).tinted(ink)

    private fun SpannableStringBuilder.tinted(@ColorRes ink: Int) = apply { setSpan(ForegroundColorSpan(ui.color(ink)), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

    private fun SpannableStringBuilder.dot(more: CharSequence) = append(" · ").append(more)

    private fun quiet(label: Int, onClick: () -> Unit): TextView = button(label, Ui.Tier.QUIET, onClick)

    private fun button(label: Int, tier: Ui.Tier, onClick: () -> Unit): TextView = ui.button(words(label), tier, onClick = onClick)

    private fun words(id: Int, vararg args: Any): String = context.getString(id, *args)

    private companion object {
        /** How wide a prompt may be, of the screen (the web's 85%). */
        const val SHARE = 0.85f
        const val DOOR = 48
        const val LINES = 8
        const val EVERY = 20_000L
    }
}

/** How far off a moment is, for the words that say it. */
enum class Wait {
    SHORTLY, NEAR, FAR;

    companion object {
        /** Past this the clock says more than the wait (the web's `pickUpWhen`). */
        private const val CLOCK_FROM = 90 * 60_000L

        fun of(at: Long, now: Long): Wait = when {
            at <= now -> SHORTLY
            at - now < CLOCK_FROM -> NEAR
            else -> FAR
        }
    }
}

/** [WaitingView] as the one item under a list's rows, there while something waits. */
class WaitingAdapter(private val view: WaitingView) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    var waits = false
        private set

    init {
        view.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    /** Whether it reads this way already. */
    fun shows(groups: List<WaitingWords>, reopens: Long?, parked: Boolean): Boolean = view.shows(groups, reopens, parked)

    /** Whether the foot came or went. */
    fun show(groups: List<WaitingWords>, reopens: Long?, parked: Boolean): Boolean {
        view.show(groups, reopens, parked)
        val was = waits
        waits = groups.isNotEmpty()
        if (waits == was) return false
        if (waits) notifyItemInserted(0) else notifyItemRemoved(0)
        return true
    }

    override fun getItemCount(): Int = if (waits) 1 else 0

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        (view.parent as? ViewGroup)?.removeView(view)
        return object : RecyclerView.ViewHolder(view) {}
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) = Unit
}
