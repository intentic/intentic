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
import dev.intentic.app.core.CardGroup
import dev.intentic.app.core.DraftCard
import dev.intentic.app.ui.Ui
import dev.intentic.app.usage.UsageStrip

/**
 * What a lane's presses reach: the Finished heading's archive door and Clear, the archive's Close; a long lane's foot; the
 * Attention lane's line of what waits elsewhere, whose Show goes there; the accounts' limits over the lanes; and the drafts.
 */
interface LaneActs {
    fun openArchive()

    fun clearFinished()

    fun closeArchive()

    /** Deletes the whole archive for good, once asked. */
    fun purgeArchive()

    /** Folds the drafts, or brings them back. */
    fun foldDrafts()

    /** Draws [LANE_PAGE] more of the cards [lane]'s foot folds. */
    fun more(lane: BoardLane)

    /** Folds [lane] back to its window. */
    fun fewer(lane: BoardLane)

    /** Opens [sandbox], the one that waits, or the sandbox sheet when several do. */
    fun showElsewhere(sandbox: String?)

    /** Every account's limits, from [provider]'s. */
    fun showUsage(provider: String)

    /** The words back in the New agent sheet, to be written on and sent. */
    fun write(draft: DraftCard)

    /** The words thrown away, with an Undo. */
    fun discard(draft: DraftCard)
}

/** A card whose clock is moved on while it is in the list. */
interface Clocked {
    fun tick(now: Long)
}

/** The board's rows. The diff runs off the main thread (ListAdapter), so a whole-board event costs a frame nothing. */
class BoardAdapter(private val ui: Ui, private val acts: CardActs, private val lanes: LaneActs, private val paged: PagedActs) : ListAdapter<BoardRow, BoardAdapter.Holder>(SAME) {
    private val ages = AgeText(ui.context)
    private var now = System.currentTimeMillis()

    // The cards in the list now, whose clocks run; one that comes into it is put right as it does.
    private val attached = HashSet<Clocked>()

    class Holder(view: View) : RecyclerView.ViewHolder(view)

    /**
     * Moves the clock of every card in the list on to [at]. The rows are not told of a change: that lays the whole list
     * out again, and a list laid out draws the whole window.
     */
    fun tick(at: Long) {
        now = at
        for (card in attached) card.tick(at)
    }

    override fun onViewAttachedToWindow(holder: Holder) {
        val card = holder.itemView as? Clocked ?: return
        attached += card
        card.tick(now)
    }

    override fun onViewDetachedFromWindow(holder: Holder) {
        attached -= holder.itemView as? Clocked ?: return
    }

    override fun getItemViewType(position: Int): Int =
        when (getItem(position)) {
            is BoardRow.Lane, is BoardRow.Archive -> LANE
            is BoardRow.Card -> CARD
            is BoardRow.Elsewhere -> ELSEWHERE
            is BoardRow.Usage -> USAGE
            is BoardRow.Draft -> DRAFT
            is BoardRow.More -> MORE
            is BoardRow.Paged -> PAGED
            is BoardRow.Pile -> PILE
            is BoardRow.Group, is BoardRow.Drafts -> GROUP
        }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(
            when (viewType) {
                LANE -> LaneHeading(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
                ELSEWHERE -> ElsewhereLine(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
                USAGE -> UsageStrip(ui, lanes::showUsage).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
                DRAFT -> DraftRow(ui, lanes, ages).apply { layoutParams = onItsOwn() }
                MORE -> LaneFoot(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
                PAGED -> PagedCard(ui, paged).apply { layoutParams = onItsOwn() }
                PILE -> ui.button("", Ui.Tier.QUIET) {}.apply {
                    gravity = android.view.Gravity.CENTER_VERTICAL
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.WRAP_CONTENT, RecyclerView.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
                    ui.onGround(this)
                }
                GROUP -> GroupHeading(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
                else -> AgentCard(ui, acts, ages).apply { layoutParams = onItsOwn() }
            },
        )

    // A card's place in the list: clear of the screen's sides and of the cards beside it.
    private fun onItsOwn() = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT).apply {
        setMargins(ui.dp(12), ui.dp(5), ui.dp(12), ui.dp(5))
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        when (val row = getItem(position)) {
            is BoardRow.Lane -> (holder.itemView as LaneHeading).lane(row, lanes)
            is BoardRow.Archive -> (holder.itemView as LaneHeading).archive(row, lanes)
            is BoardRow.Drafts -> (holder.itemView as GroupHeading).bind(R.string.agents_active_groups_drafts, row.count, row.folded, lanes::foldDrafts)
            is BoardRow.Draft -> (holder.itemView as DraftRow).bind(row.draft, now)
            is BoardRow.Usage -> (holder.itemView as UsageStrip).bind(row.gauges)
            is BoardRow.Card -> (holder.itemView as AgentCard).bind(row, now)
            is BoardRow.More -> (holder.itemView as LaneFoot).bind(row, lanes)
            is BoardRow.Paged -> (holder.itemView as PagedCard).bind(row)
            is BoardRow.Group -> (holder.itemView as GroupHeading).bind(
                when (row.group) {
                    CardGroup.Next -> R.string.agents_active_groups_next
                    CardGroup.Routines -> R.string.agents_active_groups_routines
                },
                row.count,
                row.folded,
            ) { paged.fold(row.group) }
            is BoardRow.Pile -> (holder.itemView as TextView).apply {
                text = if (row.opened) context.getString(R.string.ui_action_show_fewer) else context.getString(R.string.agents_child_rows_calls_more, row.folded.toString())
                setOnClickListener { paged.pile(row.pile) }
            }
            is BoardRow.Elsewhere -> (holder.itemView as ElsewhereLine).apply {
                bind(row, underHeading = position > 0)
                setOnClickListener { lanes.showElsewhere(row.sandbox) }
            }
        }
    }

    /** The card a row draws, for the swipe; null on a heading. */
    fun cardAt(position: Int): BoardRow.Card? = currentList.getOrNull(position) as? BoardRow.Card

    /** The draft a row draws, for the swipe; null on any other. */
    fun draftAt(position: Int): DraftCard? = (currentList.getOrNull(position) as? BoardRow.Draft)?.draft

    private companion object {
        const val LANE = 0
        const val CARD = 1
        const val ELSEWHERE = 2
        const val USAGE = 3
        const val DRAFT = 4
        const val MORE = 5
        const val PAGED = 6
        const val PILE = 7
        const val GROUP = 8

        val SAME = object : DiffUtil.ItemCallback<BoardRow>() {
            override fun areItemsTheSame(old: BoardRow, new: BoardRow): Boolean =
                (old is BoardRow.Lane && new is BoardRow.Lane && old.lane == new.lane) ||
                    (old is BoardRow.More && new is BoardRow.More && old.lane == new.lane) ||
                    (old is BoardRow.Archive && new is BoardRow.Archive) ||
                    (old is BoardRow.Elsewhere && new is BoardRow.Elsewhere) ||
                    (old is BoardRow.Usage && new is BoardRow.Usage) ||
                    (old is BoardRow.Drafts && new is BoardRow.Drafts) ||
                    (old is BoardRow.Draft && new is BoardRow.Draft && old.draft.agent == new.draft.agent) ||
                    (old is BoardRow.Card && new is BoardRow.Card && old.card.id == new.card.id) ||
                    (old is BoardRow.Paged && new is BoardRow.Paged && old.card.id == new.card.id) ||
                    (old is BoardRow.Pile && new is BoardRow.Pile && old.pile == new.pile) ||
                    (old is BoardRow.Group && new is BoardRow.Group && old.group == new.group)

            override fun areContentsTheSame(old: BoardRow, new: BoardRow): Boolean = old == new
        }
    }
}

/**
 * A lane's heading, its name alone as the web's `LaneHeader.vue` draws it, a heading to TalkBack that says how many
 * cards the lane holds too; the Finished lane's carries the archive's door and Clear (`FinishedLaneActions.vue`), and
 * the open archive's its Delete all, which asks first, and its Close. Without a press it is the mock's `.lane`, as tall as
 * its words; with one, 48 dp.
 */
class LaneHeading(private val ui: Ui) : LinearLayout(ui.context) {
    private val label = ui.text("", Ui.Type.LABEL).apply {
        ui.onGround(this)
        ViewCompat.setAccessibilityHeading(this, true)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val door = ui.iconButton(R.drawable.ic_board_history, "") {}.apply {
        setImageDrawable(ui.icon(R.drawable.ic_board_history, R.color.muted))
    }
    private val clear = ui.button(ui.context.getString(R.string.ui_action_clear), Ui.Tier.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
    private val purge = ui.button(ui.context.getString(R.string.agents_agents_view_delete_all), Ui.Tier.QUIET) {}.apply {
        setTextColor(ui.color(R.color.danger))
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
    private val close = ui.iconButton(R.drawable.ic_board_close, ui.context.getString(R.string.ui_action_close)) {}

    init {
        orientation = HORIZONTAL
        gravity = android.view.Gravity.CENTER_VERTICAL
        addView(label)
        addView(door)
        addView(clear)
        addView(purge)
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
        purge.visibility = GONE
        close.visibility = GONE
        fit()
    }

    fun archive(row: BoardRow.Archive, acts: LaneActs) {
        name(context.getString(R.string.shared_archived), row.count)
        door.visibility = GONE
        clear.visibility = GONE
        purge.visibility = if (row.purges) VISIBLE else GONE
        purge.contentDescription = context.getString(R.string.agents_agents_view_delete_all_archived_agents, row.count.toString())
        purge.setOnClickListener { acts.purgeArchive() }
        close.visibility = if (row.open) VISIBLE else GONE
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
        val pressed = door.visibility == VISIBLE || clear.visibility == VISIBLE || purge.visibility == VISIBLE || close.visibility == VISIBLE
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
    // Public Sans at 500, the mock's `--w5`.
    private val medium = ui.face(R.font.public_sans, ui.weight(500))

    init {
        ui.style(this, Ui.Type.META)
        ui.onGround(this)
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
        text = ui.pressed(words, row.name, show, medium)
        contentDescription = "$words, $show"
    }

    private companion object {
        // How far the line's target reaches up into the heading's foot, and down into the first card's top margin.
        const val HEADING_FOOT = 10
        const val CARD_MARGIN = 5
    }
}

/**
 * The foot of a lane longer than its window: "53 earlier · 18 new · Show" draws the next of them over it, and Show fewer
 * folds the lane again. How many are not read yet is said in the content's ink, as they are news the reader cannot see.
 */
class LaneFoot(private val ui: Ui) : LinearLayout(ui.context) {
    private val medium = ui.face(R.font.public_sans, ui.weight(500))
    private val line = ui.text("", Ui.Type.META).apply {
        ui.onGround(this)
        gravity = android.view.Gravity.CENTER_VERTICAL
        minHeight = ui.dp(48)
        setPadding(ui.dp(16), 0, ui.dp(8), 0)
        background = ui.press(null, 12f, insetX = 8, insetY = 6)
        isClickable = true
        isFocusable = true
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val fewer = ui.button(ui.context.getString(R.string.ui_action_show_fewer), Ui.Tier.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }

    init {
        orientation = HORIZONTAL
        gravity = android.view.Gravity.CENTER_VERTICAL
        setPadding(0, 0, ui.dp(8), 0)
        addView(line)
        addView(fewer)
    }

    fun bind(row: BoardRow.More, acts: LaneActs) {
        // Only Finished is a history: what Active folds has yet to go.
        val count = context.getString(if (row.lane == BoardLane.Finished) R.string.ui_action_show_earlier else R.string.agents_child_rows_calls_more, row.folded.toString())
        val fresh = if (row.fresh > 0) context.resources.getQuantityString(R.plurals.chat_transcript_view_new_below, row.fresh, row.fresh.toString()) else null
        val show = context.getString(R.string.agents_agents_view_show_them)
        // Larger text takes a second line, which starts at a dot and never between a count and its word.
        val (counted, news) = listOf(count, fresh).map { it?.replace(' ', '\u00A0') }
        line.text = ui.pressed(listOfNotNull(counted, news).joinToString("  ·  "), news, show, medium)
        line.contentDescription = listOfNotNull(count, fresh, show).joinToString(", ")
        // Everything is on show: Show fewer keeps its place at the row's end.
        line.visibility = if (row.folded > 0) VISIBLE else INVISIBLE
        line.setOnClickListener { acts.more(row.lane) }
        fewer.visibility = if (row.opened) VISIBLE else GONE
        fewer.setOnClickListener { acts.fewer(row.lane) }
    }
}

/** [words] on the board's own ground ending in a press: [strong] in them in the content's ink, [press] in the link's, both in [medium]. */
private fun Ui.pressed(words: String, strong: String?, press: String, medium: android.graphics.Typeface): CharSequence {
    val text = android.text.SpannableStringBuilder(words).append("  ·  ").append(press)
    fun mark(from: Int, to: Int, ink: Int) {
        text.setSpan(android.text.style.ForegroundColorSpan(color(ink)), from, to, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        text.setSpan(Ui.FaceSpan(medium), from, to, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    strong?.let(words::lastIndexOf)?.takeIf { it >= 0 }?.let { mark(it, it + strong.length, R.color.content) }
    mark(text.length - press.length, text.length, R.color.link)
    return text
}
