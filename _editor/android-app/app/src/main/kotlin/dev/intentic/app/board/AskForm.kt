package dev.intentic.app.board

import dev.intentic.app.conversation.AskCardView
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPermissionInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.PermissionDecision
import dev.intentic.app.core.Standing

/**
 * A waiting card's fastest answer, as the board draws it under the card's meta row (redesign area 5). Worked out once
 * per board event from the [BoardCard] the board already holds ([askForm]), so binding a card reads it and nothing more.
 */
sealed interface AskForm {
    /** A question whose choices fit on the card: each a button, the recommended one ([accent]) the accent, then Other…. */
    data class Choices(val request: String, val question: String, val options: List<CardOption>, val accent: Int?) : AskForm

    /** A question that does not fit, or an ask the board has not read yet: its words, if known, and its press (the sheet). */
    data class Sheet(val text: String?) : AskForm

    /** A plan: its first steps, Review plan (the sheet) and Approve. */
    data class Plan(val request: String, val steps: List<String>) : AskForm

    /** A permission: what it would do and its command, Skip and Allow once. */
    data class Permission(val request: String, val title: String, val program: String?) : AskForm

    /**
     * A hand-off, an offer, a page, or what the last turn asked as it closed: its words, when known, and its press, which
     * opens the conversation at its deck.
     */
    data class Other(val words: String?) : AskForm

    /** A land that was refused: its press opens the changes, where the report says what stands in the way. */
    data object Report : AskForm
}

/** Standings that wait on the reader for a plan, a question or a permission: the sheet answers them. */
private val SHEET_STANDINGS = setOf(Standing.Question, Standing.Permission, Standing.ApprovalNeeded)

/** Standings that wait on the reader for anything else: a hand-off, an offer, a page. The conversation answers them. */
private val OTHER_STANDINGS = setOf(Standing.SetupNeeded, Standing.NeedsYou, Standing.ReleaseNeeded, Standing.WaitingOn)

/** Standings of a land that was refused, by a clash or by the reader's own edits. */
private val REFUSED_LANDS = setOf(Standing.LandConflict, Standing.Edits)

/**
 * Whether [card] itself waits on the reader (its family's calls are its riders' own). [answered] is the request the
 * reader answered here and the core may still name: while it does, the card shows no ask, and then what comes next.
 */
fun waits(card: BoardCard, answered: String? = null): Boolean {
    if (card.archived) return false
    val ask = card.ask
    if (ask != null) return ask.requestId != answered
    if (answered != null || card.familyCalls > 0u) return false
    return card.standing in SHEET_STANDINGS || card.standing in OTHER_STANDINGS
}

/**
 * The form [card]'s answer takes on the board, or null where it asks for nothing: it waits on the reader ([waits]), its
 * last turn closed on a question, or its land was refused. [words] is what a read of its asks said (an ask the compact one
 * does not cover); [fits] says whether a question's choices sit on one row.
 */
fun askForm(card: BoardCard, answered: String? = null, words: String? = null, fits: (BoardAsk) -> Boolean): AskForm? {
    if (!waits(card, answered)) return if (card.archived || answered != null || card.familyCalls > 0u) null else afterwards(card)
    val ask = card.ask ?: return if (card.standing in OTHER_STANDINGS) AskForm.Other(words) else AskForm.Sheet(words)
    return when (ask.kind) {
        CardRowKind.Question ->
            if (ask.inline && ask.options.isNotEmpty() && fits(ask)) {
                AskForm.Choices(ask.requestId, ask.title, ask.options, accentOf(ask.options))
            } else {
                AskForm.Sheet(ask.title)
            }
        CardRowKind.Plan -> AskForm.Plan(ask.requestId, ask.steps)
        CardRowKind.Permission -> AskForm.Permission(ask.requestId, ask.title, ask.program)
        else -> AskForm.Other(ask.title)
    }
}

// What a card asks for with no turn of its own waiting mid-way: nothing a read of its asks would find.
private fun afterwards(card: BoardCard): AskForm? = when (card.standing) {
    Standing.LeftOpen -> AskForm.Other(card.asked)
    in REFUSED_LANDS -> AskForm.Report
    else -> null
}

/** The choice the accent goes to: the first the card recommends; none when it recommends none, as no step is the one. */
fun accentOf(options: List<CardOption>): Int? = options.indexOfFirst { it.recommended == true }.takeIf { it >= 0 }

/**
 * Whether buttons [widths] wide, then Other… [other] wide, [gap] apart, sit on one row [room] wide: the card's own
 * measure of what the core marked `inline` by its characters.
 */
fun fitsOneRow(widths: List<Float>, other: Float, gap: Float, room: Float): Boolean =
    widths.sum() + other + gap * widths.size <= room

/**
 * Whether the request the reader answered on [card] is still the card's to hide: while the card names it, or names no
 * ask while it still waits on a plan, a question or a permission (the core's word on what comes next is on its way).
 */
fun stillAnswered(card: BoardCard?, request: String): Boolean {
    if (card == null || card.archived) return false
    val ask = card.ask ?: return card.standing in SHEET_STANDINGS
    return ask.requestId == request
}

/**
 * An answer pressed on a card, held for the Undo window before it goes (as the archive's Undo stands under a filing).
 * One is held at a time: holding the next sends the one before at once, since its Undo has left the screen.
 */
data class Held(val agent: String, val request: String, val answer: CardAnswer, val until: Long)

class AnswerHold(private val window: Long) {
    var held: Held? = null
        private set

    /** Holds [answer] until [now] plus the window, and hands back the one it displaced, to send now. */
    fun hold(agent: String, request: String, answer: CardAnswer, now: Long): Held? {
        val before = held
        held = Held(agent, request, answer, now + window)
        return before
    }

    /** Undo: the held answer for [request] never goes. */
    fun undo(request: String): Held? = held?.takeIf { it.request == request }?.also { held = null }

    /** The held answer once its window has passed at [now], to send; null while Undo still stands. */
    fun due(now: Long): Held? = held?.takeIf { now >= it.until }?.also { held = null }

    /** Everything held, to send now: the board is being left, and its Undo with it. */
    fun release(): Held? = held.also { held = null }
}

/**
 * The answer a card's own press sends: a choice picked, a plan approved, a permission allowed once or skipped. Skip is
 * the web's ([AskCardView.SKIP_FEEDBACK]): it refuses that one call and the turn goes on, as the notification's Deny
 * does; ending the turn is the conversation's Stop.
 */
object Answers {
    fun choice(request: String, question: String, label: String): CardAnswer =
        CardAnswer.Question(CardAnswerQuestionInner(request, hashMapOf(question to listOf(label)), cancelled = false))

    fun approve(request: String): CardAnswer =
        CardAnswer.Plan(CardAnswerPlanInner(request, approve = true, feedback = null))

    fun permission(request: String, allow: Boolean): CardAnswer =
        CardAnswer.Permission(
            if (allow) {
                CardAnswerPermissionInner(request, PermissionDecision.Once)
            } else {
                CardAnswerPermissionInner(request, PermissionDecision.Deny, feedback = AskCardView.SKIP_FEEDBACK)
            },
        )
}
