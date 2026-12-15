package dev.intentic.app.board

import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.R
import dev.intentic.app.core.BoardLane
import dev.intentic.app.ui.Ui

/**
 * What a lane heading's presses reach: the Finished lane's archive door and Clear, the archive's Close; and the
 * Attention lane's line of what waits elsewhere, whose Show opens the sandbox sheet.
 */
interface LaneActs {
    fun openArchive()

    fun clearFinished()

    fun closeArchive()

    fun showElsewhere()
}

/** The board's rows. The diff runs off the main thread (ListAdapter), so a whole-board event costs a frame nothing. */
class BoardAdapter(private val ui: Ui, private val acts: CardActs, private val lanes: LaneActs) : ListAdapter<BoardRow, BoardAdapter.Holder>(SAME) {
    private val ages = AgeText(ui.context)
    private var now = System.currentTimeMillis()

    class Holder(view: View) : RecyclerView.ViewHolder(view)

    /** Moves every card's clock on to [at], without rebuilding a row. */
    fun tick(at: Long) {
        now = at
        notifyItemRangeChanged(0, itemCount, TICK)
    }

    override fun getItemViewType(position: Int): Int =
        when (getItem(position)) {
            is BoardRow.Lane, is BoardRow.Archive -> LANE
            is BoardRow.Card -> CARD
            is BoardRow.Elsewhere -> ELSEWHERE
        }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(
            when (viewType) {
                LANE -> LaneHeading(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
                ELSEWHERE -> ElsewhereLine(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                    setOnClickListener { lanes.showElsewhere() }
                }
                else -> AgentCard(ui, acts, ages).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT).apply {
                        setMargins(ui.dp(12), ui.dp(5), ui.dp(12), ui.dp(5))
                    }
                }
            },
        )

    override fun onBindViewHolder(holder: Holder, position: Int, payloads: MutableList<Any>) {
        if (payloads.isNotEmpty() && payloads.all { it === TICK }) {
            (holder.itemView as? AgentCard)?.tick(now)
            return
        }
        onBindViewHolder(holder, position)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        when (val row = getItem(position)) {
            is BoardRow.Lane -> (holder.itemView as LaneHeading).lane(row, lanes)
            is BoardRow.Archive -> (holder.itemView as LaneHeading).archive(row, lanes)
            is BoardRow.Card -> (holder.itemView as AgentCard).bind(row.card, row.tray, row.evidence, now, row.ask)
            is BoardRow.Elsewhere -> (holder.itemView as ElsewhereLine).bind(row, underHeading = position > 0)
        }
    }

    /** The card a row draws, for the swipe; null on a heading. */
    fun cardAt(position: Int): BoardRow.Card? = currentList.getOrNull(position) as? BoardRow.Card

    private companion object {
        const val LANE = 0
        const val CARD = 1
        const val ELSEWHERE = 2
        val TICK = Any()

        val SAME = object : DiffUtil.ItemCallback<BoardRow>() {
            override fun areItemsTheSame(old: BoardRow, new: BoardRow): Boolean =
                (old is BoardRow.Lane && new is BoardRow.Lane && old.lane == new.lane) ||
                    (old is BoardRow.Archive && new is BoardRow.Archive) ||
                    (old is BoardRow.Elsewhere && new is BoardRow.Elsewhere) ||
                    (old is BoardRow.Card && new is BoardRow.Card && old.card.id == new.card.id)

            override fun areContentsTheSame(old: BoardRow, new: BoardRow): Boolean = old == new
        }
    }
}

/**
 * A lane's heading, its name alone as the web's `LaneHeader.vue` draws it, a heading to TalkBack that says how many
 * cards the lane holds too; the Finished lane's carries the archive's door and Clear (`FinishedLaneActions.vue`), and
 * the open archive's its Close. Without a press it is the mock's `.lane`, as tall as its words; with one, 48 dp.
 */
class LaneHeading(private val ui: Ui) : LinearLayout(ui.context) {
    private val label = ui.text("", Ui.Type.LABEL, R.color.muted).apply {
        ViewCompat.setAccessibilityHeading(this, true)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val door = ui.iconButton(R.drawable.ic_board_history, "") {}.apply {
        setImageDrawable(ui.icon(R.drawable.ic_board_history, R.color.muted))
    }
    private val clear = ui.button(ui.context.getString(R.string.ui_action_clear), Ui.Tier.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
    private val close = ui.iconButton(R.drawable.ic_board_close, ui.context.getString(R.string.ui_action_close)) {}

    init {
        orientation = HORIZONTAL
        gravity = android.view.Gravity.CENTER_VERTICAL
        addView(label)
        addView(door)
        addView(clear)
        addView(close)
    }

    fun lane(row: BoardRow.Lane, acts: LaneActs) {
        name(context.getString(labelOf(row.lane)), row.count)
        door.visibility = if (row.archive != null) VISIBLE else GONE
        door.contentDescription = row.archive?.let { context.getString(R.string.agents_agents_view_open_archive, it) }
        door.setOnClickListener { acts.openArchive() }
        clear.visibility = if (row.clearable > 0) VISIBLE else GONE
        clear.contentDescription = context.getString(R.string.agents_agents_view_archive_every_finished_agent)
        clear.setOnClickListener { acts.clearFinished() }
        close.visibility = GONE
        fit()
    }

    fun archive(row: BoardRow.Archive, acts: LaneActs) {
        name(context.getString(R.string.shared_archived), row.count)
        door.visibility = GONE
        clear.visibility = GONE
        close.visibility = VISIBLE
        close.setOnClickListener { acts.closeArchive() }
        fit()
    }

    // The name on screen; the count is TalkBack's, which would not hear it otherwise ("Attention, 4 agents").
    private fun name(name: String, count: Int) {
        label.text = name
        label.contentDescription = "$name, ${context.resources.getQuantityString(R.plurals.agents_family_stop_agents, count, count)}"
    }

    // The mock's `.lane` (12 over the words, 8 under, the card's own 5 of it) with its words on the cards' edge plus 4,
    // inside the board's 12; a lane with a press is that press's 48 dp tall.
    private fun fit() {
        val pressed = door.visibility == VISIBLE || clear.visibility == VISIBLE || close.visibility == VISIBLE
        val least = if (pressed) ui.dp(48) else 0
        if (minimumHeight != least) minimumHeight = least
        setPadding(ui.dp(16), ui.dp(if (pressed) 6 else 14), ui.dp(4), ui.dp(if (pressed) 0 else 3))
    }

    private companion object {
        // The lane names the web board shows (boardLanes.ts).
        fun labelOf(lane: BoardLane): Int =
            when (lane) {
                BoardLane.Attention -> R.string.shared_attention
                BoardLane.Active -> R.string.shared_active
                BoardLane.Finished -> R.string.shared_finished
            }
    }
}

/**
 * "2 waiting in website · Show" under the Attention heading (the mock's `.elsewhere`): what needs the reader in their
 * other sandboxes, the one sandbox's name in the content's ink and Show in the link's. One press, the whole line.
 *
 * Its words are the next line under the heading, as in the mock, and the first card follows them: the 48 dp a finger
 * is promised reaches up into the heading's foot and down into the card's margin, neither of which takes a press.
 */
class ElsewhereLine(private val ui: Ui) : TextView(ui.context) {
    // Public Sans at 500, the mock's `--w5`; TypefaceSpan takes a Typeface only from API 28.
    private val medium = ui.face(R.font.public_sans, ui.weight(500))

    init {
        ui.style(this, Ui.Type.META)
        setTextColor(ui.color(R.color.muted))
        gravity = android.view.Gravity.CENTER_VERTICAL
        // The mock's line sits close under its heading; a finger's 48 dp is its target all the same, its words in its
        // upper half, so the card under it comes as close as the mock's.
        minHeight = ui.dp(48)
        setPadding(ui.dp(16), ui.dp(14), ui.dp(16), ui.dp(16))
        background = ui.press(null, 12f, insetX = 8, insetY = 8)
        isClickable = true
        isFocusable = true
    }

    fun bind(row: BoardRow.Elsewhere, underHeading: Boolean) {
        (layoutParams as? android.view.ViewGroup.MarginLayoutParams)?.let { margins ->
            margins.topMargin = if (underHeading) -ui.dp(HEADING_FOOT) else 0
            margins.bottomMargin = -ui.dp(CARD_MARGIN)
        }
        val res = context.resources
        val words = if (row.name != null) {
            res.getQuantityString(R.plurals.agents_agents_view_waiting_in_sandbox, row.count, row.count.toString(), row.name)
        } else {
            res.getQuantityString(R.plurals.agents_agents_view_waiting_in_sandboxes, row.count, row.count.toString(), row.sandboxes.toString())
        }
        val show = context.getString(R.string.agents_agents_view_show_them)
        val text = android.text.SpannableStringBuilder(words).append("  ·  ")
        row.name?.let { name ->
            val at = words.lastIndexOf(name)
            if (at >= 0) mark(text, at, at + name.length, R.color.content)
        }
        val start = text.length
        text.append(show)
        mark(text, start, text.length, R.color.link)
        this.text = text
        contentDescription = "$words, $show"
    }

    private fun mark(text: android.text.SpannableStringBuilder, from: Int, to: Int, ink: Int) {
        text.setSpan(android.text.style.ForegroundColorSpan(ui.color(ink)), from, to, SPAN)
        text.setSpan(FaceSpan(medium), from, to, SPAN)
    }

    private class FaceSpan(private val face: android.graphics.Typeface) : android.text.style.MetricAffectingSpan() {
        override fun updateDrawState(paint: android.text.TextPaint) {
            paint.typeface = face
        }

        override fun updateMeasureState(paint: android.text.TextPaint) {
            paint.typeface = face
        }
    }

    private companion object {
        const val SPAN = android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
        // How far the line's target reaches up into the heading's foot, and down into the first card's top margin.
        const val HEADING_FOOT = 10
        const val CARD_MARGIN = 5
    }
}
