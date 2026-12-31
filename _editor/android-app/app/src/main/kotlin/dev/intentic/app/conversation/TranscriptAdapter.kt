package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.R
import dev.intentic.app.core.Spans
import dev.intentic.app.ui.Ui

/**
 * The conversation's rows as RecyclerView items. [count] is what the list has been told (RowCount), never what the
 * core holds by now. A drawn row is a [RowView]; a card or a page adds its buttons under the text; the one row being
 * selected is a [SelectableRow] until its copy toolbar closes.
 */
class TranscriptAdapter(
    private val cache: () -> RowCache,
    private val look: RowLook,
    private val ui: Ui,
    private val actions: CardActions,
    /** A tap on a row's press: the row, the press's `Spans.ACT_*`, and what it acts on. */
    private val pressed: (position: Int, action: Int, value: Int) -> Unit,
    /** A row about to be swapped for its stand-in or back: the list keeps its top at `top`, or where it is. */
    private val keep: (position: Int, top: Int?) -> Unit,
) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    private val buttons = CardButtons(ui, actions)
    private val side = look.dp(SIDE)
    var count = 0
    private var selecting = RecyclerView.NO_POSITION
    private var touchX = 0f
    private var touchY = 0f
    private var held: Press? = null

    /** Whether words of a row are being picked. */
    val picking: Boolean get() = selecting != RecyclerView.NO_POSITION

    /** A long press: the row, its top on the list as the finger went down, and where on the row it did. */
    private class Press(var position: Int, val top: Int, val x: Float, val y: Float)

    /** A card or a page: its words and its buttons in a frame, and over the frame the steps that [lead] to it. */
    @SuppressLint("ViewConstructor")
    private class Framed(context: Context, look: RowLook, ui: Ui) : LinearLayout(context) {
        val lead = RowView(context, look)
        val words = RowView(context, look, bubbled = false)
        val answers = LinearLayout(context).apply { orientation = VERTICAL }

        init {
            orientation = VERTICAL
            val side = look.dp(SIDE)
            addView(lead.apply { setPadding(side, 0, side, 0) })
            addView(LinearLayout(context).apply {
                orientation = VERTICAL
                background = ui.surface(R.color.card, radius = 12, stroke = R.color.line)
                val inset = look.dp(RowCache.CARD_PADDING)
                setPadding(inset, look.dp(4f), inset, look.dp(8f))
                addView(words)
                addView(answers)
            }, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { setMargins(side, look.dp(RowView.GAP), side, look.dp(RowView.GAP)) })
        }
    }

    class Holder(view: View) : RecyclerView.ViewHolder(view)

    override fun getItemCount(): Int = count

    override fun getItemViewType(position: Int): Int =
        when {
            position == selecting -> SELECTING
            cache().get(position).kind.let { it == Spans.VIEW_CARD || it == Spans.VIEW_PAGE } -> CARD
            else -> TEXT
        }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val view: View = when (viewType) {
            SELECTING -> SelectableRow(parent.context, look) { unselect() }
            CARD -> Framed(parent.context, look, ui)
            else -> RowView(parent.context, look).apply { setPadding(side, 0, side, 0) }
        }
        view.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        val holder = Holder(view)
        val press = { action: Int, value: Int -> holder.bindingAdapterPosition.takeIf { it != RecyclerView.NO_POSITION }?.let { pressed(it, action, value) } ?: Unit }
        val drawn = (view as? RowView) ?: (view as? Framed)?.words
        drawn?.onPress = press
        (view as? Framed)?.lead?.onPress = press
        // Long press, set once per holder: what the row offers (its menu), selecting its text in place among them.
        drawn?.setOnLongClickListener {
            val position = holder.bindingAdapterPosition
            val x = drawn.touchX + (if (view === drawn) 0 else side + look.dp(RowCache.CARD_PADDING))
            val y = drawn.touchY
            if (position != RecyclerView.NO_POSITION) {
                val top = view.top - (view.layoutParams as RecyclerView.LayoutParams).topMargin + drawn.gone
                val press = Press(position, top, x, y).also { held = it }
                actions.rowMenu(position, cache().get(position).text) { select(press) }
            }
            true
        }
        return holder
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        val row = cache().get(position)
        holder.itemView.alpha = if (row.past) PAST else 1f
        when (val view = holder.itemView) {
            is SelectableRow -> view.bind(row, side, touchX, touchY)
            is RowView -> view.show(row, position)
            is Framed -> {
                view.lead.visibility = if (row.lead == null) View.GONE else View.VISIBLE
                view.lead.show(row.lead ?: row, position)
                view.words.show(row, position)
                buttons.fill(view.answers, row.card, page = row.kind == Spans.VIEW_PAGE, pageId = row.pageId)
            }
        }
        cache().buildAhead(position - AHEAD, position + AHEAD)
    }

    // The words being picked hold still while the row goes on under them: put in again they lose the pick, and with it
    // the copy toolbar. The row is drawn with all that came since when they are let go.
    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int, payloads: List<Any>) {
        if (holder.itemView !is SelectableRow || payloads.isEmpty()) onBindViewHolder(holder, position)
    }

    private fun select(press: Press) {
        if (press.position !in 0 until count) return
        unselect()
        selecting = press.position
        touchX = press.x
        touchY = press.y
        keep(press.position, press.top)
        notifyItemChanged(press.position)
    }

    /** Back to the drawn row, once the copy toolbar is gone. */
    fun unselect() {
        val was = selecting
        selecting = RecyclerView.NO_POSITION
        if (was != RecyclerView.NO_POSITION && was < count) {
            keep(was, null)
            notifyItemChanged(was)
        }
    }

    /** A structural change moves the selected row, and the one a menu is open on, with the rest, or ends the selection. */
    fun shifted(notice: Notice) {
        selecting = if (notice is Notice.All) RecyclerView.NO_POSITION else moved(selecting, notice)
        held?.let { it.position = moved(it.position, notice) }
    }

    private fun moved(position: Int, notice: Notice): Int = when {
        position == RecyclerView.NO_POSITION -> position
        notice is Notice.Inserted && notice.at <= position -> position + notice.count
        notice is Notice.Removed && position in notice.at until notice.at + notice.count -> RecyclerView.NO_POSITION
        notice is Notice.Removed && notice.at < position -> position - notice.count
        else -> position
    }

    companion object {
        const val SIDE = 16f
        /** What a topic since left is drawn at (the web's `.chat-past`): plainly behind, its words still past 4.5:1 to read. */
        private const val PAST = 0.65f
        /** How many rows either side of a bound one are laid out ahead of the scroll. */
        const val AHEAD = 12
        private const val TEXT = 0
        private const val CARD = 1
        private const val SELECTING = 2
    }
}
