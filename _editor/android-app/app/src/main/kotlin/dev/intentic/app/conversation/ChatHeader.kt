package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import androidx.annotation.ColorRes
import androidx.annotation.StringRes
import dev.intentic.app.R
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars

/**
 * A conversation's bar, as the web's phone header draws it: back, the title whose chevron opens the Chats sheet, the
 * status glyph, the Chat | Changes switch, and the session's actions. A draft has a title and a glyph only: nothing
 * of it exists to change yet.
 */
@SuppressLint("ViewConstructor")
class ChatHeader(
    private val ui: Ui,
    back: () -> Unit,
    chats: () -> Unit,
    changes: () -> Unit,
    menu: () -> Unit,
) : LinearLayout(ui.context) {
    private val context = ui.context
    private val title = ui.barTitle("").apply { layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f) }
    private val chevron = ImageView(context).apply {
        setImageDrawable(ui.icon(R.drawable.ic_expand, R.color.muted))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(20), ui.dp(20)).apply { marginStart = ui.dp(2) }
    }
    // The title and its chevron are one press, and one TalkBack stop: "Title, switch chat".
    private val titled = ui.row(title, chevron).apply {
        layoutParams = LayoutParams(0, ui.dp(48), 1f).apply { marginStart = ui.dp(4) }
        setPadding(ui.dp(4), 0, ui.dp(4), 0)
        background = ui.ripple()
        isClickable = true
        isFocusable = true
        setOnClickListener { chats() }
    }
    private val glyph = ImageView(context).apply { layoutParams = FrameLayout.LayoutParams(ui.dp(18), ui.dp(18), Gravity.CENTER) }
    private val spinner = ProgressBar(context, null, android.R.attr.progressBarStyleSmall).apply {
        isIndeterminate = true
        indeterminateTintList = ColorStateList.valueOf(ui.color(R.color.link))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = FrameLayout.LayoutParams(ui.dp(18), ui.dp(18), Gravity.CENTER)
        visibility = View.GONE
    }
    private val standing = FrameLayout(context).apply {
        addView(glyph)
        addView(spinner)
        layoutParams = LayoutParams(ui.dp(32), ui.dp(48))
    }
    private val chat = toggle(R.drawable.ic_chat_bubble, R.string.shared_chat, selected = true) {}
    private val change = toggle(R.drawable.ic_changes_doc, R.string.shared_changes, selected = false) { changes() }
    private val pages = ui.row(chat, change).apply {
        background = ui.surface(R.color.line_subtle, radius = 24)
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(4) }
    }
    private val actions = ui.iconButton(R.drawable.ic_session_menu, context.getString(R.string.agents_agent_detail_session_actions)) { menu() }

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(ui.iconButton(R.drawable.ic_back, context.getString(R.string.ui_action_back)) { back() })
        addView(titled)
        addView(standing)
        addView(pages)
        addView(actions)
        setPadding(ui.dp(4), ui.dp(4), ui.dp(4), ui.dp(4))
        padForBars(bottom = false)
    }

    /** The title as it reads now, and its standing: [draft] hides what only an agent that exists has. */
    fun show(name: String, look: Standing, draft: Boolean) {
        if (title.text != name) title.text = name
        titled.contentDescription = name + context.getString(R.string.agents_agent_detail_switch_chat)
        spinner.visibility = if (look.spins) View.VISIBLE else View.GONE
        glyph.visibility = if (look.spins) View.GONE else View.VISIBLE
        look.icon?.let { glyph.setImageDrawable(ui.icon(it, look.tint)) }
        standing.contentDescription = context.getString(look.label)
        pages.visibility = if (draft) View.GONE else View.VISIBLE
        actions.visibility = if (draft) View.GONE else View.VISIBLE
    }

    // One half of the Chat | Changes switch: a 48dp-wide press, said as a tab that is or is not the one shown.
    private fun toggle(icon: Int, @StringRes label: Int, selected: Boolean, onClick: () -> Unit): ImageView =
        ImageView(context).apply {
            setImageDrawable(ui.icon(icon, if (selected) R.color.content else R.color.muted))
            contentDescription = context.getString(label)
            scaleType = ImageView.ScaleType.CENTER
            background = if (selected) ui.surface(R.color.card, radius = 24, stroke = R.color.line) else ui.ripple()
            layoutParams = LayoutParams(ui.dp(48), ui.dp(48))
            isSelected = selected
            setOnClickListener { onClick() }
        }

    /** What the glyph by the title says, as the web's `agentStatusMeta` draws a conversation's status. */
    data class Standing(val icon: Int?, @ColorRes val tint: Int, @StringRes val label: Int, val spins: Boolean = false)

    companion object {
        val DRAFT = Standing(R.drawable.ic_status_draft, R.color.subtle, R.string.agents_agent_status_draft)

        /** The daemon's status word, and whether a turn is live on this screen right now. */
        fun standingOf(status: String?, live: Boolean): Standing =
            when {
                live || status == "running" -> Standing(null, R.color.link, R.string.shared_running, spins = true)
                status == "resuming" -> Standing(null, R.color.link, R.string.agents_agent_status_resuming, spins = true)
                status == "landing" -> Standing(null, R.color.link, R.string.agents_words_landing, spins = true)
                status == "awaiting" -> Standing(R.drawable.ic_status_awaiting, R.color.info, R.string.shared_needs)
                status == "landed" -> Standing(R.drawable.ic_status_landed, R.color.success, R.string.agents_agent_status_landed)
                status == "ready" -> Standing(R.drawable.ic_status_ready, R.color.link, R.string.agents_agent_status_ready_to_land)
                status == "conflict" -> Standing(R.drawable.ic_status_warning, R.color.warning, R.string.agents_agent_status_conflict)
                status == "interrupted" -> Standing(R.drawable.ic_status_warning, R.color.warning, R.string.agents_agent_status_interrupted)
                status == "error" -> Standing(R.drawable.ic_status_error, R.color.danger, R.string.agents_agent_status_error)
                status == "stopping" || status == "dismissing" -> Standing(R.drawable.ic_status_stopped, R.color.subtle, R.string.agents_agent_status_stopping)
                status == "stopped" -> Standing(R.drawable.ic_status_stopped, R.color.subtle, R.string.agents_agent_status_stopped)
                else -> Standing(R.drawable.ic_status_idle, R.color.subtle, R.string.agents_agent_status_idle)
            }
    }
}
