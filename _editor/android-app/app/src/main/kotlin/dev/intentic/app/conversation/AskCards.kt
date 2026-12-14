package dev.intentic.app.conversation

import android.app.AlertDialog
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import dev.intentic.app.R
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerHelpInner
import dev.intentic.app.core.CardAnswerOfferInner
import dev.intentic.app.core.CardAnswerPermissionInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.OfferKind
import dev.intentic.app.core.PermissionDecision
import dev.intentic.app.ui.Ui

/** What the dock's cards ask of the screen beyond answering: the composer's words, and the row a card was asked in. */
interface AskHost : CardActions {
    /** What the composer holds: a plan's notes. */
    fun notes(): String

    fun clearNotes()

    /** Scrolls the transcript to the row the card was asked in. */
    fun showInChat(index: Int)
}

/**
 * The cards waiting on a person, as the web's ask dock draws them over the composer: each a line (its kind and what it
 * asks), and the open one whole, with every answer the web's card offers. A question's picks and typed words are kept
 * by request id, so a card folded and opened again keeps them.
 */
class AskCards(private val ui: Ui, private val host: AskHost) {
    private val context = ui.context
    private val picked = HashMap<String, HashMap<String, MutableSet<String>>>()
    private val typed = HashMap<String, HashMap<String, String>>()

    /** The folded line: pressing it opens the card. */
    fun line(ask: AskCard, open: () -> Unit): View {
        val words = title(ask).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
        val unfold = ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.ic_fold, R.color.muted))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        val line = ui.row(words, unfold).apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(8))
            background = ui.ripple()
            isClickable = true
            isFocusable = true
            contentDescription = "${kindOf(ask)} ${ask.label}, ${context.getString(R.string.chat_ask_dock_unfold)}"
            setOnClickListener { open() }
        }
        return line
    }

    /** The open card: its title and words, its answers, and the way back to where it was asked. */
    fun open(ask: AskCard, fold: () -> Unit): View {
        val card = ui.column()
        val header = ui.row(
            title(ask).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) },
            ui.iconButton(R.drawable.ic_expand, context.getString(R.string.chat_ask_dock_fold)) { fold() },
        )
        card.addView(header)
        ask.body?.takeIf(String::isNotBlank)?.let { body ->
            card.addView(ui.text(body, 14f, 400, R.color.muted).apply {
                maxLines = BODY_LINES
                ellipsize = android.text.TextUtils.TruncateAt.END
                setPadding(0, ui.dp(2), 0, ui.dp(6))
            })
        }
        ask.program?.let { program ->
            card.addView(ui.mono(program).apply {
                maxLines = PROGRAM_LINES
                ellipsize = android.text.TextUtils.TruncateAt.END
                setTextIsSelectable(true)
                background = ui.surface(R.color.line_subtle, radius = 6)
                setPadding(ui.dp(10), ui.dp(8), ui.dp(10), ui.dp(8))
            }.let { ui.spaced(it, top = 4, bottom = 4) })
        }
        val status = ui.text("", 13f, 400, R.color.danger).apply { visibility = View.GONE }
        val presses = ArrayList<View>()
        fun send(answer: CardAnswer, then: () -> Unit = {}) {
            presses.forEach { it.isEnabled = false }
            host.answer(answer) { failed ->
                presses.forEach { it.isEnabled = true }
                status.visibility = if (failed == null) View.GONE else View.VISIBLE
                status.text = failed
                if (failed == null) then()
            }
        }
        val id = ask.card.requestId
        when (ask.card.kind) {
            CardRowKind.Question -> questions(ask, card, presses) { answers, cancelled -> send(CardAnswer.Question(CardAnswerQuestionInner(id, answers, cancelled))) }
            CardRowKind.Plan -> card.addView(planButtons(id, presses, ::send))
            CardRowKind.Permission -> card.addView(permission(ask, presses, ::send))
            CardRowKind.BrowserHelp, CardRowKind.TerminalHelp -> {
                val terminal = ask.card.kind == CardRowKind.TerminalHelp
                card.addView(buttons(
                    button(R.string.chat_chat_message_view_not_now, Ui.Tone.SECONDARY, presses) { send(CardAnswer.Help(CardAnswerHelpInner(id, terminal, helped = false))) },
                    button(R.string.ui_action_done, Ui.Tone.PRIMARY, presses) { send(CardAnswer.Help(CardAnswerHelpInner(id, terminal, helped = true))) },
                ))
            }
            CardRowKind.CapabilityOffer, CardRowKind.PaymentOffer, CardRowKind.CredentialOffer -> {
                val offer = when (ask.card.kind) {
                    CardRowKind.PaymentOffer -> OfferKind.Payment
                    CardRowKind.CredentialOffer -> OfferKind.Credential
                    else -> OfferKind.Capability
                }
                card.addView(buttons(
                    button(R.string.chat_chat_message_view_not_now, Ui.Tone.SECONDARY, presses) { send(CardAnswer.Offer(CardAnswerOfferInner(id, offer, accept = false))) },
                    button(R.string.views_vocabulary_accept, Ui.Tone.PRIMARY, presses) { send(CardAnswer.Offer(CardAnswerOfferInner(id, offer, accept = true))) },
                ))
            }
            // The page answers it, full screen.
            CardRowKind.PageAsk -> card.addView(buttons(button(R.string.chat_ask_dock_open_page, Ui.Tone.PRIMARY, presses) {
                ask.card.pageId?.let(host::openPage) ?: host.openOnWeb()
            }))
        }
        card.addView(ui.spaced(status, top = 6))
        card.addView(ui.button(context.getString(R.string.chat_ask_dock_show_in_chat), Ui.Tone.QUIET) { host.showInChat(ask.index.toInt()) }.apply {
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            setPadding(0, ui.dp(8), 0, ui.dp(8))
        })
        card.setPadding(ui.dp(14), ui.dp(4), ui.dp(6), ui.dp(4))
        return card
    }

    /** What the line and the card's header say: the card's kind, then what it asks. */
    private fun title(ask: AskCard): TextView {
        val kind = kindOf(ask)
        val text = android.text.SpannableStringBuilder(kind).append("  ").append(ask.label)
        text.setSpan(android.text.style.ForegroundColorSpan(ui.color(R.color.warning)), 0, kind.length, 0)
        text.setSpan(android.text.style.StyleSpan(android.graphics.Typeface.BOLD), kind.length + 2, text.length, 0)
        return ui.text(text, 14f, 400, R.color.content).apply {
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
    }

    private fun kindOf(ask: AskCard): String =
        context.getString(
            when (ask.card.kind) {
                CardRowKind.Plan -> R.string.chat_ask_dock_kind_plan
                CardRowKind.Question -> R.string.chat_ask_dock_kind_question
                CardRowKind.Permission -> R.string.chat_ask_dock_kind_permission
                CardRowKind.PageAsk -> R.string.chat_ask_dock_kind_page
                else -> R.string.chat_ask_dock_kind_other
            },
        )

    // Keep planning sends the composer's words as the notes the plan is reworked with; Approve takes them along too.
    private fun planButtons(id: String, presses: MutableList<View>, send: (CardAnswer, () -> Unit) -> Unit): View {
        val notes = { host.notes().trim().takeIf(String::isNotEmpty) }
        return buttons(
            button(R.string.chat_ask_dock_keep_planning, Ui.Tone.SECONDARY, presses) {
                send(CardAnswer.Plan(CardAnswerPlanInner(id, approve = false, feedback = notes()))) { host.clearNotes() }
            },
            button(if (notes() == null) R.string.ui_action_approve else R.string.chat_ask_dock_approve_with_notes, Ui.Tone.PRIMARY, presses) {
                val written = notes()
                send(CardAnswer.Plan(CardAnswerPlanInner(id, approve = true, feedback = written))) { if (written != null) host.clearNotes() }
            },
        )
    }

    // Skip refuses this one call and lets the turn go on; Stop refuses it and ends the turn; Allow once is the
    // one-press yes, and its caret holds the wider ones, narrowest first, each answering at once.
    private fun permission(ask: AskCard, presses: MutableList<View>, send: (CardAnswer, () -> Unit) -> Unit): View {
        val id = ask.card.requestId
        fun allow(decision: PermissionDecision, keep: Boolean = false) =
            send(CardAnswer.Permission(CardAnswerPermissionInner(id, decision, keep = keep.takeIf { it })), {})
        val once = button(R.string.chat_chat_message_view_allow_once, Ui.Tone.PRIMARY, presses) { allow(PermissionDecision.Once) }
        val wider = ArrayList<Triple<String, String?, () -> Unit>>()
        ask.card.alwaysLabel?.let { label -> wider.add(Triple(label, null) { allow(PermissionDecision.Always) }) }
        ask.keepLabel?.let { label -> wider.add(Triple(label, null) { allow(PermissionDecision.Always, keep = true) }) }
        if (!ask.alwaysAsks) {
            wider.add(Triple(
                context.getString(R.string.chat_chat_message_view_allow_everything),
                context.getString(R.string.chat_chat_message_view_allow_everything_hint),
            ) { allow(PermissionDecision.Everything) })
        }
        val more = ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.ic_expand, R.color.fill_content))
            contentDescription = context.getString(R.string.chat_chat_message_view_allow_more)
            scaleType = ImageView.ScaleType.CENTER
            background = ui.surface(R.color.primary_fill)
            layoutParams = LinearLayout.LayoutParams(ui.dp(48), ui.dp(48)).apply { marginStart = ui.dp(2) }
            visibility = if (wider.isEmpty()) View.GONE else View.VISIBLE
            setOnClickListener { allowMenu(wider, ::allow) }
        }
        presses.add(more)
        val skip = button(R.string.ui_action_skip, Ui.Tone.QUIET, presses) {
            send(CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Deny, feedback = SKIP_FEEDBACK)), {})
        }
        val stop = button(R.string.ui_action_stop, Ui.Tone.QUIET, presses) {
            send(CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Deny)), {})
        }
        once.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.4f)
        skip.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        stop.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        return ui.row(skip, stop, once, more).apply { setPadding(0, ui.dp(8), ui.dp(8), 0) }
    }

    private fun allowMenu(wider: List<Triple<String, String?, () -> Unit>>, allow: (PermissionDecision, Boolean) -> Unit) {
        val activity = context as? android.app.Activity ?: return
        val sheet = Sheet(activity, null)
        sheet.row(R.drawable.ic_check, context.getString(R.string.chat_chat_message_view_allow_once), context.getString(R.string.chat_chat_message_view_allow_once_hint), tint = R.color.link) {
            sheet.dismiss()
            allow(PermissionDecision.Once, false)
        }
        for ((label, hint, press) in wider) {
            sheet.row(if (hint == null) R.drawable.ic_session_lock else R.drawable.ic_session_bolt, label, hint) {
                sheet.dismiss()
                press()
            }
        }
        sheet.show()
    }

    // Each question's options (one at a time unless it takes several), Other for the person's own words, and Dismiss and
    // Submit for them all. Dismissing over an answer already picked asks first: it drops the answer and stops the turn.
    private fun questions(ask: AskCard, into: LinearLayout, presses: MutableList<View>, submit: (HashMap<String, List<String>>, Boolean) -> Unit) {
        val id = ask.card.requestId
        val picks = picked.getOrPut(id) { HashMap() }
        val words = typed.getOrPut(id) { HashMap() }
        lateinit var go: TextView
        fun answers(): HashMap<String, List<String>> {
            val all = HashMap<String, List<String>>()
            for (question in ask.card.questions) {
                val mine = words[question.question]?.trim().orEmpty()
                val chosen = picks[question.question].orEmpty().filter { it != OTHER }
                all[question.question] = if (mine.isEmpty() || OTHER !in picks[question.question].orEmpty()) chosen else chosen + mine
            }
            return all
        }
        fun ready() {
            val complete = answers().values.all { it.isNotEmpty() }
            go.isEnabled = complete
            go.alpha = if (complete) 1f else 0.5f
        }
        for (question in ask.card.questions) {
            if (ask.card.questions.size > 1) {
                into.addView(ui.spaced(ui.text(question.header ?: question.question, 13f, 600, R.color.muted).apply {
                    ViewCompat.setAccessibilityHeading(this, true)
                }, top = 8))
            }
            if (question.multiSelect) into.addView(ui.text(context.getString(R.string.chat_chat_question_card_select_all_apply), 12f, 400, R.color.subtle))
            val chosen = picks.getOrPut(question.question) { LinkedHashSet() }
            val options = ArrayList<Pair<String, Choice>>()
            val own = field(question, words) { ready() }
            fun toggle(label: String) {
                if (!chosen.remove(label)) {
                    if (!question.multiSelect) chosen.clear()
                    chosen.add(label)
                }
                options.forEach { (each, view) -> view.checked = each in chosen }
                own.visibility = if (OTHER in chosen) View.VISIBLE else View.GONE
                if (OTHER in chosen) own.requestFocus()
                ready()
            }
            for (option in question.options) {
                val view = Choice(option.label, option.description, question.multiSelect) { toggle(option.label) }
                options.add(option.label to view)
                into.addView(view.view)
            }
            val other = Choice(context.getString(R.string.chat_chat_question_card_other), context.getString(R.string.chat_chat_question_card_answer_in_own_words), question.multiSelect) { toggle(OTHER) }
            options.add(OTHER to other)
            into.addView(other.view)
            into.addView(ui.spaced(own, top = 4, bottom = 4))
            options.forEach { (each, view) -> view.checked = each in chosen }
            own.visibility = if (OTHER in chosen) View.VISIBLE else View.GONE
            presses.addAll(options.map { it.second.view })
        }
        val dismiss = button(R.string.ui_action_dismiss, Ui.Tone.SECONDARY, presses) {
            val started = picks.values.any { it.isNotEmpty() } || words.values.any(String::isNotBlank)
            if (!started) {
                submit(HashMap(), true)
                return@button
            }
            AlertDialog.Builder(context)
                .setMessage(R.string.chat_chat_question_card_dismiss_drops_answer)
                .setPositiveButton(R.string.chat_chat_question_card_dismiss_anyway) { _, _ -> submit(HashMap(), true) }
                .setNegativeButton(R.string.chat_chat_question_card_keep_answer, null)
                .show()
        }
        go = button(R.string.chat_chat_question_card_submit, Ui.Tone.PRIMARY, presses) { submit(answers(), false) }
        into.addView(buttons(dismiss, go))
        ready()
    }

    private fun field(question: CardQuestion, words: HashMap<String, String>, changed: () -> Unit): EditText =
        ui.field(context.getString(R.string.chat_chat_question_card_type_answer), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES).apply {
            isSingleLine = false
            maxLines = 4
            setText(words[question.question].orEmpty())
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit

                override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit

                override fun afterTextChanged(text: Editable?) {
                    words[question.question] = text?.toString().orEmpty()
                    changed()
                }
            })
        }

    private fun button(label: Int, tone: Ui.Tone, presses: MutableList<View>, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), tone, onClick).also(presses::add)

    // Answers side by side, the bright one last, as the web's card foot holds them.
    private fun buttons(vararg views: View): LinearLayout =
        ui.row(*views).apply {
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            views.forEachIndexed { index, view ->
                view.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    if (index > 0) marginStart = ui.dp(8)
                }
            }
            setPadding(0, ui.dp(8), ui.dp(8), 0)
        }

    /** One option of a question: a ring or a box, its label and its description, one TalkBack stop said as checked or not. */
    private inner class Choice(label: String, description: String?, several: Boolean, onClick: () -> Unit) {
        private val mark = ImageView(context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(18), ui.dp(18)).apply {
                marginEnd = ui.dp(12)
                topMargin = ui.dp(2)
            }
        }
        private val square = several
        val view: LinearLayout = ui.row(
            mark,
            ui.column(
                ui.text(label, 15f, 500, R.color.content),
                *listOfNotNull(description?.let { ui.text(it, 13f, 400, R.color.subtle) }).toTypedArray(),
            ).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) },
        ).apply {
            gravity = Gravity.TOP
            minimumHeight = ui.dp(48)
            setPadding(0, ui.dp(10), ui.dp(8), ui.dp(10))
            background = ui.ripple()
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }

        var checked: Boolean = false
            set(value) {
                field = value
                // Ticked when picked; else a ring for one of several, a box for any of several.
                mark.setImageDrawable(
                    when {
                        value -> ui.icon(R.drawable.ic_check, R.color.link)
                        square -> null
                        else -> ui.icon(R.drawable.ic_status_draft, R.color.subtle)
                    },
                )
                mark.background = if (square && !value) ui.surface(R.color.card, radius = 3, stroke = R.color.line_strong) else null
                ViewCompat.setAccessibilityDelegate(view, object : AccessibilityDelegateCompat() {
                    // isChecked's replacement, setChecked(int), is API 36.
                    @Suppress("DEPRECATION")
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = (if (square) android.widget.CheckBox::class.java else android.widget.RadioButton::class.java).name
                        info.isCheckable = true
                        info.isChecked = value
                    }
                })
            }
    }

    private companion object {
        const val BODY_LINES = 12
        const val PROGRAM_LINES = 8
        /** The key the Other row's pick is held under, which no option's label is. */
        const val OTHER = "\u0000other"
        /**
         * The web's `SKIP_CALL` (cardReplies.ts): the daemon hands these words to the model as the reason the call was
         * refused, so they are addressed to the agent, in English, whatever the reader's language.
         */
        const val SKIP_FEEDBACK =
            "The user declined this one call but wants you to keep going. Do not retry it: carry on another way, or without it, and say what you left undone."
    }
}
