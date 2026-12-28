package dev.intentic.app.board

import android.annotation.SuppressLint
import android.graphics.drawable.Drawable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.LeadingMarginSpan
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.core.BoardCard
import dev.intentic.app.ui.Ui

/**
 * A waiting card's fastest answer, under its head (the approved mock's `.ask`, `.plan` and `.acts`): a question's
 * choices as buttons (the recommended one the accent) and Other…; a plan's first steps with Review plan and Approve; a
 * permission's words and command with Skip and Allow once; or the ask's words and one press, in the web's verb and its
 * amber ([lookOf], `CardAsk.vue`). Made once per card view, the first time it shows a waiting card, and bound from the
 * [AskForm] the board worked out: a bind sets words and visibilities and measures nothing.
 */
@SuppressLint("ViewConstructor")
class CardAsk(private val ui: Ui, private val acts: CardActs) : LinearLayout(ui.context) {
    private val context = ui.context
    private val pad = ui.dp(Ui.CARD_PADDING)
    private val words = ui.text("", Ui.Type.BODY).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    // The mock's `.plan`: 12.1 muted at 1.6, numbered, each step's wrap under its words rather than its number.
    private val steps = ui.text("", Ui.Type.META.let { Ui.Type(it.sp, it.weight, 1.6f) }, R.color.muted).apply {
        maxLines = 6
        ellipsize = TextUtils.TruncateAt.END
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val program = ui.text("", Ui.Type.CODE, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val options = List(OPTIONS) { Choice() }
    private val other = quiet("${context.getString(R.string.chat_chat_question_card_other)}…")
    private val one = ui.button("", Ui.Tier.ACCENT, warns = true) {}
    private val review = quiet(context.getString(R.string.agents_agent_status_review_plan))
    private val approve = ui.button(context.getString(R.string.ui_action_approve), Ui.Tier.ACCENT, glyph = R.drawable.ic_check) {}
    private val skip = ui.button(context.getString(R.string.agents_agent_card_skip), Ui.Tier.QUIET) {}
    private val allow = ui.button(context.getString(R.string.chat_chat_message_view_allow_once), Ui.Tier.ACCENT, glyph = R.drawable.ic_check) {}
    private val presses = ui.row().apply {
        for (choice in options) addView(choice.view)
        for (view in listOf(other, one, review, skip, approve, allow)) addView(view)
        for (index in 0 until childCount) {
            getChildAt(index).layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
        }
    }

    /** What the card's head says of the ask to TalkBack, after its own words. */
    var spoken: String? = null
        private set

    init {
        orientation = VERTICAL
        // The plates' drops fall a little outside them.
        clipChildren = false
        clipToPadding = false
        setPadding(pad, 0, pad, 0)
        addView(ui.spaced(words, top = Ui.CARD_GAP))
        addView(ui.spaced(steps, top = Ui.CARD_GAP))
        addView(ui.spaced(program, top = 2))
        addView(presses, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
    }

    // A quiet press: words with no plate, 8 to either side (the mock's `.btn.quiet`).
    private fun quiet(label: String): TextView = ui.button(label, Ui.Tier.QUIET) {}

    fun bind(card: BoardCard, form: AskForm) {
        for (view in listOf(other, one, review, skip, approve, allow)) view.visibility = GONE
        options.forEach { it.view.visibility = GONE }
        steps.visibility = GONE
        program.visibility = GONE
        words.visibility = GONE
        presses.gravity = Gravity.START or Gravity.CENTER_VERTICAL
        spoken = null
        when (form) {
            is AskForm.Choices -> {
                say(form.question)
                form.options.take(OPTIONS).forEachIndexed { index, option ->
                    val label = option.shown ?: option.label
                    options[index].show(label, accent = index == form.accent) {
                        acts.answer(card, form.request, Answers.choice(form.request, form.question, option.label), R.string.chat_card_status_answered)
                    }
                }
                show(other) { acts.sheet(card, ownWords = true) }
            }
            is AskForm.Sheet -> {
                say(form.text)
                press(card) { acts.sheet(card) }
            }
            is AskForm.Other -> {
                say(form.words?.replace("`", ""))
                press(card) { acts.open(card) }
            }
            is AskForm.Report -> press(card) { acts.review(card) }
            is AskForm.Plan -> {
                steps.text = numbered(form.steps)
                steps.visibility = if (form.steps.isEmpty()) GONE else VISIBLE
                spoken = form.steps.joinToString(", ") { it.replace("`", "") }.takeIf(String::isNotEmpty)
                presses.gravity = Gravity.END or Gravity.CENTER_VERTICAL
                show(review) { acts.sheet(card) }
                show(approve) { acts.answer(card, form.request, Answers.approve(form.request), R.string.chat_card_status_approved) }
            }
            is AskForm.Permission -> {
                say(form.title)
                form.program?.let {
                    program.text = it
                    program.visibility = VISIBLE
                }
                spoken = listOfNotNull(form.title.takeIf(String::isNotBlank), form.program).joinToString(", ")
                presses.gravity = Gravity.END or Gravity.CENTER_VERTICAL
                show(skip) { acts.answer(card, form.request, Answers.permission(form.request, allow = false), R.string.chat_card_status_denied) }
                show(allow) { acts.answer(card, form.request, Answers.permission(form.request, allow = true), R.string.chat_card_status_allowed) }
            }
        }
        // The presses after the first stand 8 apart (the mock's `.acts` gap); a quiet one's own padding is its gap.
        var first = true
        for (index in 0 until presses.childCount) {
            val view = presses.getChildAt(index)
            if (view.visibility != VISIBLE) continue
            (view.layoutParams as LayoutParams).marginStart = if (first) 0 else ui.dp(8)
            first = false
        }
    }

    // The one press of a card that is not answered in place: the verb the web's card has for what holds it. A hand-off to a
    // browser or a terminal has none there: the card itself is the way in.
    private fun press(card: BoardCard, onClick: () -> Unit) {
        presses.gravity = Gravity.END or Gravity.CENTER_VERTICAL
        val verb = card.standing?.let(::lookOf)?.press?.verb ?: if (card.ask == null) return else R.string.ui_action_answer
        one.setText(verb)
        show(one, onClick)
    }

    private fun say(text: String?) {
        if (text.isNullOrBlank()) return
        words.text = text
        words.visibility = VISIBLE
        spoken = text
    }

    private fun show(view: View, onClick: () -> Unit) {
        view.visibility = VISIBLE
        view.setOnClickListener { onClick() }
    }

    // "1. Add `deletedAt` to the users table", each step its own paragraph, wrapped under its words, its code runs set as
    // the mock's `li code`.
    private fun numbered(steps: List<String>): CharSequence {
        val text = SpannableStringBuilder()
        val indent = ui.dp(STEP_INDENT)
        steps.forEachIndexed { index, step ->
            if (index > 0) text.append('\n')
            val start = text.length
            text.append("${index + 1}.").append(' ').append(ui.coded(step))
            text.setSpan(LeadingMarginSpan.Standard(ui.dp(4), indent), start, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        return text
    }

    /**
     * One of a question's choices as a button: the accent tier for the one the card recommends, else the boring one.
     * Both plates are made once with the button, so a bind only swaps which one it wears.
     */
    private inner class Choice {
        val view: TextView = ui.button("", Ui.Tier.BORING) {}
        private val boring: Drawable = view.background
        private val accent: Drawable by lazy(LazyThreadSafetyMode.NONE) {
            ui.press(ui.buttonFace(Ui.Tier.ACCENT), Ui.BUTTON_RADIUS, insetY = (48 - 32) / 2)
        }
        private var accented = false

        fun show(label: String, accent: Boolean, onClick: () -> Unit) {
            view.text = label
            view.visibility = VISIBLE
            if (accent != accented) {
                accented = accent
                view.background = if (accent) this.accent else boring
                view.setTextColor(ui.color(if (accent) R.color.button_accent_content else R.color.button_boring_content))
                ui.style(view, if (accent) Ui.Type.BUTTON.weighted(500) else Ui.Type.BUTTON)
            }
            view.contentDescription = if (accent) "$label, ${context.getString(R.string.capabilities_capabilities_recommended_title)}" else label
            view.setOnClickListener { onClick() }
        }
    }

    companion object {
        /** The most choices a card shows: the core's `inline` holds at most three. */
        const val OPTIONS = 3
        private const val STEP_INDENT = 18
    }
}
