package dev.intentic.app.board

import android.annotation.SuppressLint
import android.text.TextUtils
import android.view.Gravity
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.core.DraftCard
import dev.intentic.app.ui.Ui

/**
 * A message kept for a new agent and not sent, on a card of its own: a pencil where an agent's ring is, the first of its
 * words, and how long it has waited. A press puts it back in the New agent sheet; a swipe left discards it, and so does
 * a name in TalkBack's actions.
 */
@SuppressLint("ViewConstructor")
class DraftRow(private val ui: Ui, private val acts: LaneActs, private val ages: AgeText) : LinearLayout(ui.context), Clocked {
    private val said = ui.text("", Ui.Type.CARD_TITLE.weighted(400)).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val age = ui.text("", Ui.Type.META, R.color.subtle).apply {
        maxLines = 1
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = ui.dp(48)
        background = ui.cardFace()
        // The press is drawn over the face, as an agent's card draws its own.
        foreground = ui.cardPress()
        setPadding(ui.dp(Ui.CARD_PADDING), ui.dp(11), ui.dp(Ui.CARD_PADDING), ui.dp(11))
        isClickable = true
        isFocusable = true
        addView(
            ImageView(context).apply {
                setImageDrawable(ui.icon(R.drawable.ic_board_pencil, R.color.muted))
                scaleType = ImageView.ScaleType.CENTER_INSIDE
                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                val side = ui.dp(3)
                setPadding(side, side, side, side)
                // The ring's place on an agent's card, so the words of both start on one line down the board.
                layoutParams = LayoutParams(ui.dp(22), ui.dp(22)).apply { marginEnd = ui.dp(10) }
            },
        )
        addView(said)
        addView(age)
        for (piece in listOf(said, age)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private var draft: DraftCard? = null
    private var discard = 0

    fun bind(draft: DraftCard, now: Long) {
        this.draft = draft
        said.text = draft.said()
        age.text = null
        tick(now)
        setOnClickListener { acts.write(draft) }
        ViewCompat.removeAccessibilityAction(this, discard)
        discard = ViewCompat.addAccessibilityAction(this, context.getString(R.string.ui_action_discard)) { _, _ ->
            acts.discard(draft)
            true
        }
    }

    override fun tick(now: Long) {
        val since = draft?.since ?: return
        val shown = ages.of(ageOf(since, now))
        if (shown == age.text.toString()) return
        age.text = shown
        contentDescription = "${context.getString(R.string.agents_agent_status_draft)}, ${said.text}, $shown"
    }
}
