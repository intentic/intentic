package dev.intentic.app.conversation

import android.graphics.Rect
import android.text.SpannableString
import android.text.style.ForegroundColorSpan
import android.text.style.UnderlineSpan
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.R
import dev.intentic.app.core.CameFrom
import dev.intentic.app.core.CameFromKind
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui

/**
 * What a conversation was cut from, or opened to judge, over its first row (the web's `ChatForkLine` and
 * `ChatFreshLine`); a press opens that one. It lies over the list, in room the list keeps above that row, and moves with
 * it: a row of its own would shift the place every row has in the core.
 */
class OriginLine(private val ui: Ui, private val list: TranscriptList) {
    private var from: CameFrom? = null

    val view: TextView = ui.text("", Ui.Type.META, R.color.subtle).apply {
        gravity = Gravity.CENTER
        setPadding(ui.dp(24), 0, ui.dp(24), 0)
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.dp(HEIGHT))
        visibility = View.INVISIBLE
    }

    init {
        list.view.addItemDecoration(object : RecyclerView.ItemDecoration() {
            override fun getItemOffsets(out: Rect, row: View, rows: RecyclerView, state: RecyclerView.State) {
                out.set(0, if (stands && rows.getChildAdapterPosition(row) == 0) ui.dp(HEIGHT) else 0, 0, 0)
            }
        })
        list.view.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) = place()
        })
        list.view.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> place() }
    }

    // Not before the conversation's own first row is here: above it there is more of the conversation.
    private val stands: Boolean get() = from != null && !list.more

    fun show(from: CameFrom?) {
        if (from == this.from) return
        this.from = from
        if (from != null) {
            say(from)
            view.isClickable = !from.gone
            if (!from.gone) view.setOnClickListener { it.context.startActivity(ConversationActivity.intent(it.context, from.agent)) }
        }
        list.view.invalidateItemDecorations()
    }

    private fun say(from: CameFrom) {
        val context = view.context
        val fork = from.kind == CameFromKind.Fork
        val title = when {
            from.gone -> context.getString(if (fork) R.string.chat_chat_fork_line_chat_no_longer_here else R.string.agents_fresh_session_origin_gone)
            else -> from.title ?: context.getString(if (fork) R.string.chat_chat_fork_line_source_chat else AppState.snapshot.words.untitledAgent)
        }
        val words = when (from.kind) {
            CameFromKind.Fork -> "${context.getString(R.string.chat_chat_fork_line_forked)} $title"
            CameFromKind.Review -> context.getString(R.string.agents_fresh_session_line_of, context.getString(R.string.agents_fresh_session_line_kind_review), title)
            CameFromKind.Test -> context.getString(R.string.agents_fresh_session_line_of, context.getString(R.string.agents_fresh_session_line_kind_test), title)
            CameFromKind.Ask -> context.getString(R.string.agents_fresh_session_line_of, context.getString(R.string.agents_fresh_session_line_kind_ask), title)
        }
        view.text = SpannableString(words).apply {
            val at = words.lastIndexOf(title)
            if (from.gone || at < 0) return@apply
            setSpan(UnderlineSpan(), at, at + title.length, 0)
            setSpan(ForegroundColorSpan(ui.color(R.color.muted)), at, at + title.length, 0)
        }
    }

    private fun place() {
        val first = if (stands) list.view.layoutManager?.findViewByPosition(0) else null
        view.visibility = if (first == null) View.INVISIBLE else View.VISIBLE
        if (first != null) view.translationY = (first.top - (first.layoutParams as ViewGroup.MarginLayoutParams).topMargin - ui.dp(HEIGHT)).toFloat()
    }

    private companion object {
        /** A press for a finger, though it is one quiet line. */
        const val HEIGHT = 48
    }
}
