package dev.intentic.app.conversation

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
            CARD -> LinearLayout(parent.context).apply {
                orientation = LinearLayout.VERTICAL
                background = ui.surface(R.color.card, radius = 12, stroke = R.color.line)
                val inset = look.dp(RowCache.CARD_PADDING)
                setPadding(inset, look.dp(4f), inset, inset)
                addView(RowView(parent.context, look, bubbled = false))
                addView(LinearLayout(parent.context).apply { orientation = LinearLayout.VERTICAL })
            }
            else -> RowView(parent.context, look).apply { setPadding(side, 0, side, 0) }
        }
        view.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            if (viewType == CARD) setMargins(side, look.dp(RowView.GAP), side, look.dp(RowView.GAP))
        }
        val holder = Holder(view)
        val tapped = (view as? RowView) ?: ((view as? LinearLayout)?.getChildAt(0) as? RowView)
        tapped?.onPress = { action, value -> holder.bindingAdapterPosition.takeIf { it != RecyclerView.NO_POSITION }?.let { pressed(it, action, value) } }
        // Long press, set once per holder: what the row offers (its menu), selecting its text in place among them.
        val drawn = (view as? RowView) ?: ((view as? LinearLayout)?.getChildAt(0) as? RowView)
        drawn?.setOnLongClickListener {
            val position = holder.bindingAdapterPosition
            val x = drawn.touchX + (if (view === drawn) 0 else view.paddingLeft)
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
        when (val view = holder.itemView) {
            is SelectableRow -> view.bind(row, side, touchX, touchY)
            is RowView -> view.show(row, position)
            is LinearLayout -> {
                (view.getChildAt(0) as RowView).show(row, position)
                buttons.fill(view.getChildAt(1) as LinearLayout, row.card, page = row.kind == Spans.VIEW_PAGE, pageId = row.pageId)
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
        /** How many rows either side of a bound one are laid out ahead of the scroll. */
        const val AHEAD = 12
        private const val TEXT = 0
        private const val CARD = 1
        private const val SELECTING = 2
    }
}
