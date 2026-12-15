package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import androidx.annotation.StringRes
import dev.intentic.app.R
import dev.intentic.app.board.RingView
import dev.intentic.app.core.Ring
import dev.intentic.app.ui.Ui

/**
 * A conversation's bar, 56dp, as the approved mock draws it: back, the agent's progress ring (the board's own, its
 * tray's count inside), the title whose chevron opens the Chats sheet, what the agent changed (`+64 −12`, the boring
 * tier, which opens Changes) and the session's actions. The ring says the status; a draft has its title alone.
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
    private val ring = RingView(context, RING).apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(2) }
    }
    // The title and its chevron are one press, and one TalkBack stop: "Title, switch chat". As wide as its words (cut
    // short when they run long), so the chevron follows them; the room after it is the bar's own.
    private val title = ui.barTitle("", Ui.Type.HEADER).apply {
        setCompoundDrawablesRelative(null, null, ui.icon(R.drawable.ic_chevron_down, R.color.muted).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null)
        compoundDrawablePadding = ui.dp(4)
        // Not `height`: a TextView's set height replaces its one line with a pixel limit, and the title wraps.
        minHeight = ui.dp(48)
        setPadding(ui.dp(4), 0, ui.dp(4), 0)
        background = ui.ripple()
        isClickable = true
        isFocusable = true
        setOnClickListener { chats() }
    }
    private val titled = android.widget.FrameLayout(context).apply {
        addView(title, android.widget.FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.START or Gravity.CENTER_VERTICAL))
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(4) }
    }
    // Made with the bar, so the first change the agent writes only fills it in.
    private val diff = Pill(ui, ui.buttonFace(Ui.Tier.BORING), Ui.BUTTON_RADIUS, plate = 30, side = 10).apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(4) }
        visibility = View.GONE
        setOnClickListener { changes() }
    }
    private val actions = ui.iconButton(R.drawable.ic_session_menu, context.getString(R.string.agents_agent_detail_session_actions)) { menu() }

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(ui.iconButton(R.drawable.ic_back, context.getString(R.string.ui_action_back)) { back() }.apply { isFocusedByDefault = true })
        addView(ring)
        addView(titled)
        addView(diff)
        addView(actions)
        setPadding(ui.dp(2), 0, ui.dp(2), 0)
        background = Face(ui.color(R.color.card), ui.color(R.color.line), ui.px(1f))
    }

    /**
     * The title as it reads now; the agent's [ring] and its tray's [children] (no ring for a draft); what it changed,
     * [added] and [removed] lines (no pill while it changed nothing); and [status], the daemon's word, said by the ring.
     */
    fun show(name: String, ring: Ring?, children: Int, added: Int?, removed: Int?, status: String?, live: Boolean, draft: Boolean) {
        if (title.text != name) title.text = name
        title.contentDescription = name + context.getString(R.string.agents_agent_detail_switch_chat)
        this.ring.visibility = if (ring == null || draft) View.GONE else View.VISIBLE
        ring?.let { this.ring.show(it, quiet = false, children = children) }
        this.ring.contentDescription = context.getString(statusWord(status, live))
        this.ring.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        val changed = !draft && ((added ?: 0) > 0 || (removed ?: 0) > 0)
        diff.visibility = if (changed) View.VISIBLE else View.GONE
        if (changed) {
            val plus = "+${added ?: 0}"
            val minus = "−${removed ?: 0}"
            diff.say(listOf(plus to ui.color(R.color.success), minus to ui.color(R.color.danger)))
            diff.contentDescription = "${context.getString(R.string.shared_changes)}: $plus $minus"
        }
        actions.visibility = if (draft) View.GONE else View.VISIBLE
    }

    /** The mock's `--header` ground with its hairline along the foot (`inset 0 -1px 0 var(--line)`), in one pass. */
    private class Face(private val fill: Int, line: Int, private val hair: Float) : Drawable() {
        private val ground = Paint().apply { color = fill }
        private val rule = Paint().apply { color = line }

        override fun draw(canvas: Canvas) {
            val box = bounds
            // The line is translucent, laid over the ground as the inset shadow is, never over the rows beneath.
            canvas.drawRect(box, ground)
            canvas.drawRect(box.left.toFloat(), box.bottom - hair, box.right.toFloat(), box.bottom.toFloat(), rule)
        }

        override fun setAlpha(alpha: Int) = Unit

        override fun setColorFilter(colorFilter: ColorFilter?) = Unit

        @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.OPAQUE", "android.graphics.PixelFormat"))
        override fun getOpacity(): Int = PixelFormat.OPAQUE
    }

    companion object {
        /** The bar's height, under the status bar. */
        const val HEIGHT = 56
        private const val RING = 24f

        /** What the ring says to TalkBack: the daemon's status word, and whether a turn is live here right now. */
        @StringRes
        fun statusWord(status: String?, live: Boolean): Int =
            when {
                live || status == "running" -> R.string.shared_running
                status == "resuming" -> R.string.agents_agent_status_resuming
                status == "landing" -> R.string.agents_words_landing
                status == "awaiting" -> R.string.shared_needs
                status == "landed" -> R.string.agents_agent_status_landed
                status == "ready" -> R.string.agents_agent_status_ready_to_land
                status == "conflict" -> R.string.agents_agent_status_conflict
                status == "interrupted" -> R.string.agents_agent_status_interrupted
                status == "error" -> R.string.agents_agent_status_error
                status == "stopping" || status == "dismissing" -> R.string.agents_agent_status_stopping
                status == "stopped" -> R.string.agents_agent_status_stopped
                status == null -> R.string.agents_agent_status_draft
                else -> R.string.agents_agent_status_idle
            }
    }
}
