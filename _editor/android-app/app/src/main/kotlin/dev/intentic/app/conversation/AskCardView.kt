package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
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
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.GivenSecrets
import dev.intentic.app.core.OfferKind
import dev.intentic.app.core.PermissionDecision
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox

/**
 * What an [AskCardView]'s answers reach. The conversation's deck gives one; the board's answer sheet gives another.
 */
interface AskCallbacks {
    /** Sends [answer]; [done] gets the core's message when it refused it, null once it took it. */
    fun answer(answer: CardAnswer, done: (failed: String?) -> Unit)

    /** Shows the agent's page [pageId] full screen, in the shared WebView. */
    fun openPage(pageId: String)

    /** The agent on the web, for a card the app has no page for. */
    fun openOnWeb()

    /** The terminal an agent waits at with the ask [requestId], in the shared WebView. */
    fun openTerminal(requestId: String)

    /** What a plan's Keep planning and Approve send as its notes: the composer's words, where there is a composer. */
    fun notes(): String = ""

    fun clearNotes() = Unit

    /** Brings the row the card was asked in on screen; null where no transcript is open beside it (no "Show in chat"). */
    val showInChat: ((AskCard) -> Unit)? get() = null

    // Redesign area 5 (board answers): the board's answer sheet draws the card a little differently.
    /** In the board's answer sheet: the question at the sheet's size, a plan whole, the recommended choice picked. */
    val sheet: Boolean get() = false

    /** Open chat at the foot's near edge, where the card is answered away from its conversation. */
    val openChat: (() -> Unit)? get() = null

    /** The card's holder keeps its answers in reach under what scrolls ([AskCardView.foot]), rather than after its last line. */
    val pinsAnswers: Boolean get() = false

    /** Puts the caret in the composer, whose words answer a lone question; null where the card has its own field for them. */
    val ownWords: (() -> Unit)? get() = null

    /**
     * The conversation an answer given as a secret is stored for; null where none can be: the card's field takes words alone.
     * One that says so only later tells the card ([AskCardView.keyed]).
     */
    val secretsOf: String? get() = null
}

/**
 * One card waiting on a person, whole, with every answer the web's card offers: a permission's Skip, Stop and Allow
 * once with its wider yeses behind the caret; a question's choices, Other for the reader's own words, Dismiss and
 * Submit; a plan's Keep planning and Approve; a hand-off's, an offer's and a page's presses. Its kind and place in a
 * deck are its holder's to draw ([kindWord], [kindGlyph]). A question's picks and typed words live in the view, so a
 * view kept while its card waits keeps them, a secret's value too, which nothing else holds.
 */
@SuppressLint("ViewConstructor")
class AskCardView(private val ui: Ui, val ask: AskCard, private val callbacks: AskCallbacks) : LinearLayout(ui.context) {
    private val picks = HashMap<String, MutableSet<String>>()
    private val fields = LinkedHashMap<String, AnswerField>()
    private val presses = ArrayList<View>()
    private var pickOther: (() -> Unit)? = null
    private var answerFoot: AnswerFoot? = null
    private val status = ui.text("", Ui.Type.META, R.color.danger).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }

    /** The card's answers and what went wrong with one, for a holder that [AskCallbacks.pinsAnswers]; empty otherwise. */
    val foot: LinearLayout = ui.column().apply {
        clipChildren = false
        clipToPadding = false
    }
    private var relabel: () -> Unit = {}

    init {
        orientation = VERTICAL
        // A picked choice's drop falls a little outside it.
        clipChildren = false
        clipToPadding = false
        addView(ui.text(ui.coded(ask.label), if (callbacks.sheet) Ui.Type.QUESTION else Ui.Type.ITEM).apply { ViewCompat.setAccessibilityHeading(this, true) })
        ask.body?.takeIf(String::isNotBlank)?.let { body ->
            // Whole wherever it scrolls over its answers: nobody approves a plan they were shown twelve lines of.
            addView(ui.spaced(ui.text(ui.coded(body), Ui.Type.BODY, R.color.muted).apply {
                maxLines = if (callbacks.sheet || callbacks.pinsAnswers) Int.MAX_VALUE else BODY_LINES
                ellipsize = TextUtils.TruncateAt.END
            }, top = 4))
        }
        ask.program?.let { program ->
            // The mock's `.well`: the terminal's ground, 10 round, inside the faintest rule.
            addView(ui.spaced(ui.text(program, Ui.Type.CODE).apply {
                // A command is allowed as it reads, so where the card scrolls none of it is cut.
                maxLines = if (callbacks.pinsAnswers) Int.MAX_VALUE else PROGRAM_LINES
                ellipsize = TextUtils.TruncateAt.END
                setTextIsSelectable(true)
                background = ui.surface(R.color.terminal, radius = 10, stroke = R.color.line_subtle)
                setPadding(ui.dp(11), ui.dp(8), ui.dp(11), ui.dp(8))
            }, top = 8))
        }
        answers()
        if (callbacks.pinsAnswers) foot.addView(ui.spaced(status, top = 4), 0) else addView(ui.spaced(status, top = 4))
    }

    /**
     * Whether [foot] stands at the end of the words' lines rather than under them, as wide as its answers: then the way to
     * the chat is left out, and what went wrong with an answer is said over the words, where there is width for it.
     */
    fun beside(on: Boolean) {
        val holder = if (on) this else foot
        if (status.parent === holder) return
        (status.parent as ViewGroup).removeView(status)
        holder.addView(status, 0)
        answerFoot?.bare = on
    }

    /** The composer's words changed, which a plan's Approve takes along: its label says so before it is pressed. */
    fun noted() = relabel()

    // What answers it, by its kind, along the foot (a question's choices above that).
    private fun answers() {
        val id = ask.card.requestId
        when (ask.card.kind) {
            CardRowKind.Question -> questions { answers, secrets, cancelled -> send(CardAnswer.Question(CardAnswerQuestionInner(id, answers, cancelled, secrets))) }
            CardRowKind.Plan -> plan(id)
            CardRowKind.Permission -> permission()
            CardRowKind.BrowserHelp, CardRowKind.TerminalHelp -> {
                val terminal = ask.card.kind == CardRowKind.TerminalHelp
                val notNow = button(R.string.chat_chat_message_view_not_now, Ui.Tier.BORING) { send(CardAnswer.Help(CardAnswerHelpInner(id, terminal, helped = false))) }
                val done = button(R.string.ui_action_done, if (terminal) Ui.Tier.BORING else Ui.Tier.ACCENT) { send(CardAnswer.Help(CardAnswerHelpInner(id, terminal, helped = true))) }
                // What it asks for is done in its terminal, so the way there is the bright one; Done stays beside it for a
                // reader back from there.
                if (terminal) foot(notNow, done, button(R.string.chat_chat_message_view_open_terminal, Ui.Tier.ACCENT) { callbacks.openTerminal(id) })
                else foot(notNow, done)
            }
            CardRowKind.CapabilityOffer, CardRowKind.PaymentOffer, CardRowKind.CredentialOffer -> {
                val offer = when (ask.card.kind) {
                    CardRowKind.PaymentOffer -> OfferKind.Payment
                    CardRowKind.CredentialOffer -> OfferKind.Credential
                    else -> OfferKind.Capability
                }
                foot(
                    button(R.string.chat_chat_message_view_not_now, Ui.Tier.BORING) { send(CardAnswer.Offer(CardAnswerOfferInner(id, offer, accept = false))) },
                    button(R.string.views_vocabulary_accept, Ui.Tier.ACCENT) { send(CardAnswer.Offer(CardAnswerOfferInner(id, offer, accept = true))) },
                )
            }
            // The page answers it, full screen.
            CardRowKind.PageAsk -> foot(button(R.string.chat_ask_dock_open_page, Ui.Tier.ACCENT) {
                ask.card.pageId?.let(callbacks::openPage) ?: callbacks.openOnWeb()
            })
        }
    }

    /** Other picked with the caret in its field, for a reader who already chose to answer in their own words. */
    fun ownWords() = pickOther?.invoke()

    /** Whether its answers may be secrets is known now, or has changed: what is typed stays, with a key beside it or without. */
    fun keyed() = fields.values.forEach { it.keyed = callbacks.secretsOf != null }

    private fun send(answer: CardAnswer, then: () -> Unit = {}) {
        val secrets = (answer as? CardAnswer.Question)?.content?.secrets?.values?.keys.orEmpty()
        presses.forEach { it.isEnabled = false }
        // A secret is stored before its answer goes, which takes longer than a press.
        if (secrets.isNotEmpty()) answerFoot?.alpha = BUSY
        callbacks.answer(answer) { failed ->
            presses.forEach { it.isEnabled = true }
            answerFoot?.alpha = 1f
            // Said by the one field that held a secret, where one did: it is what may not have been stored, and it has it still.
            val field = secrets.singleOrNull()?.let(fields::get)
            field?.refused(failed)
            status.visibility = if (failed == null || field != null) View.GONE else View.VISIBLE
            status.text = failed
            if (failed == null) then()
        }
    }

    // Keep planning sends the composer's words as the notes the plan is reworked with; Approve takes them along too.
    private fun plan(id: String) {
        val notes = { callbacks.notes().trim().takeIf(String::isNotEmpty) }
        val approve = button(R.string.ui_action_approve, Ui.Tier.ACCENT) {
            val written = notes()
            send(CardAnswer.Plan(CardAnswerPlanInner(id, approve = true, feedback = written))) { if (written != null) callbacks.clearNotes() }
        }
        relabel = {
            val said = context.getString(if (notes() == null) R.string.ui_action_approve else R.string.chat_ask_dock_approve_with_notes)
            if (approve.text.toString() != said) approve.text = said
        }
        relabel()
        foot(
            button(R.string.chat_ask_dock_keep_planning, Ui.Tier.BORING) {
                send(CardAnswer.Plan(CardAnswerPlanInner(id, approve = false, feedback = notes()))) { callbacks.clearNotes() }
            },
            approve,
        )
    }

    // Skip refuses this one call and lets the turn go on; Stop refuses it and ends the turn (both quiet, as the web's, so
    // the yes is the press that stands out); Allow once is the one-press yes, and its caret holds the wider ones,
    // narrowest first, each answering at once.
    private fun permission() {
        val id = ask.card.requestId
        fun allow(decision: PermissionDecision, keep: Boolean = false) =
            send(CardAnswer.Permission(CardAnswerPermissionInner(id, decision, keep = keep.takeIf { it })))
        val wider = ArrayList<Triple<String, String?, () -> Unit>>()
        ask.card.alwaysLabel?.let { label -> wider.add(Triple(label, null) { allow(PermissionDecision.Always) }) }
        ask.keepLabel?.let { label -> wider.add(Triple(label, null) { allow(PermissionDecision.Always, keep = true) }) }
        if (!ask.alwaysAsks) {
            wider.add(Triple(
                context.getString(R.string.chat_chat_message_view_allow_everything),
                context.getString(R.string.chat_chat_message_view_allow_everything_hint),
            ) { allow(PermissionDecision.Everything) })
        }
        val skip = button(R.string.ui_action_skip, Ui.Tier.QUIET) {
            send(CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Deny, feedback = SKIP_FEEDBACK)))
        }
        val stop = button(R.string.ui_action_stop, Ui.Tier.QUIET) {
            send(CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Deny)))
        }
        // A hair under the button's own sides, so the four presses share a 360dp phone's line with Show in chat.
        listOf(skip, stop).forEach { it.setPadding(ui.dp(6), 0, ui.dp(6), 0) }
        // One split press, as the web's: Allow once squared where its caret meets it, a hair apart.
        val radius = ui.px(Ui.BUTTON_RADIUS)
        val once = ui.button(context.getString(R.string.chat_chat_message_view_allow_once), Ui.Tier.ACCENT) { allow(PermissionDecision.Once) }.also(presses::add)
        if (wider.isEmpty()) {
            foot(skip, stop, once)
            return
        }
        once.background = ui.press(ui.buttonFace(Ui.Tier.ACCENT, corners = floatArrayOf(radius, 0f, 0f, radius)), Ui.BUTTON_RADIUS, insetY = 8)
        val more = ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.ic_chevron_down, R.color.button_accent_content).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) })
            contentDescription = context.getString(R.string.chat_chat_message_view_allow_more)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(ui.dp(12), ui.dp(17), ui.dp(12), ui.dp(17))
            background = ui.press(ui.buttonFace(Ui.Tier.ACCENT, corners = floatArrayOf(0f, radius, radius, 0f)), Ui.BUTTON_RADIUS, insetY = 8)
            layoutParams = LayoutParams(ui.dp(40), ui.dp(48)).apply { marginStart = ui.dp(1) }
            setOnClickListener { allowMenu(wider, ::allow) }
        }.also(presses::add)
        foot(skip, stop, ui.row(once, more).apply { clipChildren = false })
    }

    private fun allowMenu(wider: List<Triple<String, String?, () -> Unit>>, allow: (PermissionDecision, Boolean) -> Unit) {
        val activity = context as? Activity ?: return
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

    // Each question's options (one at a time unless it takes several), Other for the reader's own words, and Dismiss and
    // Submit for them all; one with no options is its field alone. Dismissing over an answer already picked asks first: it
    // drops the answer and stops the turn.
    private fun questions(submit: (HashMap<String, List<String>>, GivenSecrets?, Boolean) -> Unit) {
        lateinit var go: TextView
        // What is typed counts while its field is up: Other unpicked keeps it, for the reader to come back to.
        fun own(question: String): OwnAnswer = fields[question]?.own?.takeIf { OTHER in picks[question].orEmpty() && it.given } ?: OwnAnswer()
        fun answers(): HashMap<String, List<String>> {
            val all = HashMap<String, List<String>>()
            for ((question) in ask.card.questions) {
                all[question] = picks[question].orEmpty().filter { it != OTHER } + listOf(own(question).words.trim()).filter(String::isNotEmpty)
            }
            return all
        }
        fun secrets(): Map<String, String> =
            ask.card.questions.mapNotNull { (question) -> own(question).secret?.let { question to it } }.toMap()
        fun ready() {
            val secrets = secrets()
            val complete = answers().all { (question, given) -> given.isNotEmpty() || question in secrets }
            go.isEnabled = complete
            go.alpha = if (complete) 1f else 0.5f
        }
        ask.card.questions.forEachIndexed { index, question ->
            // The first is the card's own title; each after it is asked in the same words' size, over its choices.
            if (index > 0) {
                addView(ui.spaced(ui.text(ui.coded(question.question), if (callbacks.sheet) Ui.Type.QUESTION else Ui.Type.ITEM).apply {
                    ViewCompat.setAccessibilityHeading(this, true)
                }, top = 16))
            }
            if (question.multiSelect) addView(ui.text(context.getString(R.string.chat_chat_question_card_select_all_apply), Ui.Type.META, R.color.subtle))
            val chosen = picks.getOrPut(question.question) { LinkedHashSet() }
            val asksSecret = question.secret == true && callbacks.secretsOf != null
            if (asksSecret || question.options.isEmpty()) chosen.add(OTHER)
            if (callbacks.sheet && chosen.isEmpty() && !question.multiSelect) question.options.firstOrNull { it.recommended == true }?.let { chosen.add(it.label) }
            val options = ArrayList<Pair<String, Choice>>()
            val own = AnswerField(
                ui,
                context.getString(R.string.chat_chat_question_card_type_answer),
                keyed = callbacks.secretsOf != null,
                own = if (asksSecret) OwnAnswer(secret = "") else OwnAnswer(),
            ) { ready() }
            fields[question.question] = own
            // A lone question's own words go in the composer under it, which also dictates and takes files. Where they may be
            // a secret they have the card's field: the composer's are a message, and are kept as one.
            val elsewhere = callbacks.ownWords.takeIf { ask.card.questions.size == 1 && !question.multiSelect && callbacks.secretsOf == null }
            fun toggle(label: String) {
                if (!chosen.remove(label)) {
                    if (!question.multiSelect) chosen.clear()
                    chosen.add(label)
                }
                options.forEach { (each, view) -> view.checked = each in chosen }
                own.visibility = if (OTHER in chosen) View.VISIBLE else View.GONE
                if (label == OTHER && OTHER in chosen) own.type()
                ready()
            }
            val first = childCount
            for (option in question.options) {
                val view = Choice(option.shown ?: option.label, option.description, question.multiSelect, option.recommended == true) { toggle(option.label) }
                options.add(option.label to view)
                addView(view.view)
            }
            if (question.options.isNotEmpty()) {
                val other = Choice(
                    context.getString(R.string.chat_chat_question_card_other),
                    context.getString(R.string.chat_chat_question_card_answer_in_own_words),
                    question.multiSelect,
                    recommended = false,
                    leads = elsewhere != null,
                ) {
                    if (elsewhere == null) {
                        toggle(OTHER)
                    } else {
                        // The words answer in place of a pick, so none is left lit beside them.
                        chosen.toList().forEach(::toggle)
                        elsewhere()
                    }
                }
                options.add(OTHER to other)
                addView(other.view)
                (getChildAt(first).layoutParams as LayoutParams).topMargin = ui.dp(6)
            }
            addView(ui.spaced(own, top = if (question.options.isEmpty()) 8 else 4, bottom = 4))
            options.forEach { (each, view) -> view.checked = each in chosen }
            own.visibility = if (OTHER in chosen) View.VISIBLE else View.GONE
            presses.addAll(options.map { it.second.view })
            if (index == 0) pickOther = { if (OTHER in chosen) own.type() else toggle(OTHER) }
        }
        val dismiss = button(R.string.ui_action_dismiss, Ui.Tier.BORING) {
            val started = picks.values.any { mine -> mine.any { it != OTHER } } || fields.values.any { it.own.given }
            if (!started) {
                submit(HashMap(), null, true)
                return@button
            }
            AlertDialog.Builder(context)
                .setMessage(R.string.chat_chat_question_card_dismiss_drops_answer)
                .setPositiveButton(R.string.chat_chat_question_card_dismiss_anyway) { _, _ -> submit(HashMap(), null, true) }
                .setNegativeButton(R.string.chat_chat_question_card_keep_answer, null)
                .create().showOverSandbox(context as Activity)
        }
        go = button(R.string.chat_chat_question_card_submit, Ui.Tier.ACCENT) {
            val agent = callbacks.secretsOf
            val secrets = secrets()
            submit(answers(), if (agent == null || secrets.isEmpty()) null else GivenSecrets(agent, HashMap(secrets)), false)
        }
        foot(dismiss, go)
        ready()
    }

    private fun button(label: Int, tier: Ui.Tier, onClick: () -> Unit): TextView =
        ui.button(context.getString(label), tier, onClick = onClick).also(presses::add)

    // The answers along the foot, the bright one last, at the far edge as the mock's `.acts.right`; "Show in chat" at
    // the near edge where a transcript is open beside the card.
    private fun foot(vararg views: View) {
        val near = callbacks.openChat?.let { open ->
            // allow(app-buttons): the way out of the sheet, not an answer
            ui.button(context.getString(R.string.agents_agent_status_open_chat), Ui.Tier.QUIET) { open() }.apply { translationX = -ui.px(8f) }
        } ?: callbacks.showInChat?.let { show ->
            ui.button(context.getString(R.string.chat_ask_dock_show_in_chat), Ui.Tier.QUIET) { show(ask) }.apply { setPadding(0, 0, ui.dp(8), 0) }
        }
        // The 48dp targets stand 8dp past the 32dp plates: the row sits that much into the card's padding below.
        val row = ui.spaced(AnswerFoot(ui, near, views.toList()).also { answerFoot = it }, top = 4)
        if (callbacks.pinsAnswers) foot.addView(row) else addView(row)
    }

    /**
     * One option of a question: a ring or a box, its label and its description, one TalkBack stop said as checked or not.
     * One that [leads] elsewhere wears a pencil and is a press, never picked.
     */
    private inner class Choice(label: String, description: String?, several: Boolean, recommended: Boolean, private val leads: Boolean = false, onClick: () -> Unit) {
        private val mark = ImageView(context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply {
                marginEnd = ui.dp(12)
                topMargin = ui.dp(1)
            }
        }
        private val square = several
        private val picked = ui.press(ui.raisedFace(14f), 14f)
        private val name: CharSequence = if (!recommended) label else SpannableStringBuilder(label).apply {
            append("  ")
            val start = length
            append(context.getString(R.string.capabilities_capabilities_recommended_title))
            setSpan(android.text.style.ForegroundColorSpan(ui.color(R.color.accent)), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(android.text.style.RelativeSizeSpan(Ui.Type.META.sp / Ui.Type.ITEM.sp), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val view: LinearLayout = ui.row(
            mark,
            ui.column(
                ui.text(name, Ui.Type.ITEM),
                *listOfNotNull(description?.let { ui.text(it, Ui.Type.META, R.color.muted) }).toTypedArray(),
            ).apply { layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f) },
        ).apply {
            gravity = Gravity.TOP
            minimumHeight = ui.dp(48)
            // The mock's `.choice`: 10 round it and 14 round its corners, set out by 10 so its words stay in line.
            setPadding(ui.dp(10), ui.dp(10), ui.dp(10), ui.dp(10))
            layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                marginStart = -ui.dp(10)
                marginEnd = -ui.dp(2)
                bottomMargin = ui.dp(2)
            }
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
                        leads -> ui.icon(R.drawable.ic_msg_edit, R.color.subtle)
                        value -> ui.icon(R.drawable.ic_check, R.color.link)
                        square -> null
                        else -> ui.icon(R.drawable.ic_status_draft, R.color.subtle)
                    },
                )
                mark.background = if (square && !value) ui.surface(R.color.card, radius = 3, stroke = R.color.line_strong) else null
                view.background = if (value) picked else ui.ripple()
                ViewCompat.setAccessibilityDelegate(view, object : AccessibilityDelegateCompat() {
                    // isChecked's replacement, setChecked(int), is API 36.
                    @Suppress("DEPRECATION")
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        if (leads) return
                        info.className = (if (square) android.widget.CheckBox::class.java else android.widget.RadioButton::class.java).name
                        info.isCheckable = true
                        info.isChecked = value
                    }
                })
            }
    }

    companion object {
        private const val BODY_LINES = 12
        private const val PROGRAM_LINES = 8
        private const val BUSY = 0.6f
        /** The key the Other row's pick is held under, which no option's label is. */
        private const val OTHER = "\u0000other"
        /**
         * The web's `SKIP_CALL` (cardReplies.ts): the daemon hands these words to the model as the reason the call was
         * refused, so they are addressed to the agent, in English, whatever the reader's language. The one copy: every
         * "no" to a permission outside the conversation (the board card's Deny, the notification's) sends it too, so it
         * refuses that one call and the turn goes on; only the deck's Stop ends the turn.
         */
        const val SKIP_FEEDBACK =
            "The user declined this one call but wants you to keep going."

        /** The kind of card in one word, the web dock's (`chat.askDock.kind.*`). */
        fun kindWord(context: Context, kind: CardRowKind): String =
            context.getString(
                when (kind) {
                    CardRowKind.Plan -> R.string.chat_ask_dock_kind_plan
                    CardRowKind.Question -> R.string.chat_ask_dock_kind_question
                    CardRowKind.Permission -> R.string.chat_ask_dock_kind_permission
                    CardRowKind.PageAsk -> R.string.chat_ask_dock_kind_page
                    else -> R.string.chat_ask_dock_kind_other
                },
            )

        /** The glyph the web's dock wears for the kind (`pendingAsks.ts` CARD_ICONS). */
        @DrawableRes
        fun kindGlyph(kind: CardRowKind): Int =
            when (kind) {
                CardRowKind.Plan -> R.drawable.glyph_list_check
                CardRowKind.Question -> R.drawable.glyph_comments
                CardRowKind.Permission -> R.drawable.glyph_shield
                CardRowKind.BrowserHelp -> R.drawable.glyph_desktop
                CardRowKind.TerminalHelp -> R.drawable.glyph_terminal
                CardRowKind.CapabilityOffer -> R.drawable.glyph_bolt
                CardRowKind.PaymentOffer -> R.drawable.glyph_credit_card
                CardRowKind.CredentialOffer -> R.drawable.glyph_key
                CardRowKind.PageAsk -> R.drawable.glyph_globe
            }
    }
}
