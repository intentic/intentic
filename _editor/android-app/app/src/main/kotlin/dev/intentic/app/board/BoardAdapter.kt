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

/** What a lane heading's presses reach: the Finished lane's archive door and Clear, the archive's Close. */
interface LaneActs {
    fun openArchive()

    fun clearFinished()

    fun closeArchive()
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
        }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder =
        Holder(
            if (viewType == LANE) {
                LaneHeading(ui).apply {
                    layoutParams = RecyclerView.LayoutParams(RecyclerView.LayoutParams.MATCH_PARENT, RecyclerView.LayoutParams.WRAP_CONTENT)
                }
            } else {
                AgentCard(ui, acts, ages).apply {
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
            is BoardRow.Card -> (holder.itemView as AgentCard).bind(row.card, row.tray, row.evidence, now)
        }
    }

    /** The card a row draws, for the swipe; null on a heading. */
    fun cardAt(position: Int): BoardRow.Card? = currentList.getOrNull(position) as? BoardRow.Card

    private companion object {
        const val LANE = 0
        const val CARD = 1
        val TICK = Any()

        val SAME = object : DiffUtil.ItemCallback<BoardRow>() {
            override fun areItemsTheSame(old: BoardRow, new: BoardRow): Boolean =
                (old is BoardRow.Lane && new is BoardRow.Lane && old.lane == new.lane) ||
                    (old is BoardRow.Archive && new is BoardRow.Archive) ||
                    (old is BoardRow.Card && new is BoardRow.Card && old.card.id == new.card.id)

            override fun areContentsTheSame(old: BoardRow, new: BoardRow): Boolean = old == new
        }
    }
}

/**
 * A lane's heading with its count, a heading to TalkBack; the Finished lane's carries the archive's door and Clear
 * (`FinishedLaneActions.vue`), and the open archive's its Close.
 */
class LaneHeading(private val ui: Ui) : LinearLayout(ui.context) {
    private val label = ui.text("", 13f, 600, R.color.muted).apply {
        ViewCompat.setAccessibilityHeading(this, true)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val door = ui.iconButton(R.drawable.ic_board_history, "") {}.apply {
        setImageDrawable(ui.icon(R.drawable.ic_board_history, R.color.muted))
    }
    private val clear = ui.button(ui.context.getString(R.string.ui_action_clear), Ui.Tone.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
    private val close = ui.iconButton(R.drawable.ic_board_close, ui.context.getString(R.string.ui_action_close)) {}

    init {
        orientation = HORIZONTAL
        gravity = android.view.Gravity.CENTER_VERTICAL
        setPadding(ui.dp(20), ui.dp(10), ui.dp(8), 0)
        minimumHeight = ui.dp(48)
        addView(label)
        addView(door)
        addView(clear)
        addView(close)
    }

    fun lane(row: BoardRow.Lane, acts: LaneActs) {
        label.text = "${context.getString(labelOf(row.lane))}  ${row.count}"
        door.visibility = if (row.archive != null) VISIBLE else GONE
        door.contentDescription = row.archive?.let { context.getString(R.string.agents_agents_view_open_archive, it) }
        door.setOnClickListener { acts.openArchive() }
        clear.visibility = if (row.clearable > 0) VISIBLE else GONE
        clear.contentDescription = context.getString(R.string.agents_agents_view_archive_every_finished_agent)
        clear.setOnClickListener { acts.clearFinished() }
        close.visibility = GONE
    }

    fun archive(row: BoardRow.Archive, acts: LaneActs) {
        label.text = "${context.getString(R.string.shared_archived)}  ${row.count}"
        door.visibility = GONE
        clear.visibility = GONE
        close.visibility = VISIBLE
        close.setOnClickListener { acts.closeArchive() }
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
