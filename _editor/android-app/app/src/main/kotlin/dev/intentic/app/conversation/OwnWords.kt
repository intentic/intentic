package dev.intentic.app.conversation

import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPageInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import kotlinx.serialization.json.JsonPrimitive

/**
 * The composer's words as the answer to a waiting card, the web's `composerAnswer` and `planFeedback` (cardReplies.ts):
 * a turn parked on a card takes no message, so words sent as one would wait behind the card they were meant for.
 */
object OwnWords {
    /**
     * Whether [card] is answered in the reader's own words; a permission or an offer takes only its presses. Nor does a
     * question that asks for a secret where one may be given ([secrets]): what the composer sends is kept in the chat.
     */
    fun answers(card: CardRow, secrets: Boolean): Boolean = when (card.kind) {
        CardRowKind.Question -> !secrets || card.questions.none { it.secret == true }
        CardRowKind.Plan, CardRowKind.PageAsk -> true
        else -> false
    }

    /** [text] and the staged [files], which an answer carries as the workspace paths it mentions; null with neither. */
    fun said(text: String, files: List<String>): String? =
        (listOf(text.trim()) + files.map { "@$it" }).filter(String::isNotEmpty).joinToString("\n").ifEmpty { null }

    /**
     * What [text] and [files] answer [ask] with: a question's, beside what is [picked] on its card; a page's answer, as the
     * JSON it takes; a plan's notes, which keep it planning and never approve it. Null with nothing said, or for a card words
     * do not answer.
     */
    fun answer(ask: AskCard, text: String, files: List<String>, picked: CardAnswerQuestionInner? = null): CardAnswer? {
        val said = said(text, files) ?: return null
        val id = ask.card.requestId
        return when (ask.card.kind) {
            CardRowKind.Question -> CardAnswer.Question(beside(ask.card, picked ?: CardAnswerQuestionInner(id, HashMap(), false), said))
            CardRowKind.Plan -> CardAnswer.Plan(CardAnswerPlanInner(id, approve = false, feedback = said))
            CardRowKind.PageAsk -> CardAnswer.Page(CardAnswerPageInner(id, value = JsonPrimitive(said).toString(), cancelled = false))
            else -> null
        }
    }

    /**
     * What is [picked] on a question's [card] with [said] beside it, the web's `questionReply`: the words answer every ask
     * nothing was picked for, since they are one reply to the card; where each has its pick they stand beside the last one's.
     */
    fun beside(card: CardRow, picked: CardAnswerQuestionInner, said: String): CardAnswerQuestionInner {
        val asks = card.questions.map { it.question }
        val open = asks.filter { picked.answers[it].isNullOrEmpty() && it !in picked.secrets?.values.orEmpty() }
        val takers = open.ifEmpty { asks.takeLast(1) }
        return picked.copy(answers = HashMap(asks.associateWith { ask -> picked.answers[ask].orEmpty() + listOf(said).filter { ask in takers } }))
    }
}
