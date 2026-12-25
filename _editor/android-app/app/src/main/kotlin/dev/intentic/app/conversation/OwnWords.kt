package dev.intentic.app.conversation

import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPageInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardRowKind
import kotlinx.serialization.json.JsonPrimitive

/**
 * The composer's words as the answer to a waiting card, the web's `composerAnswer` and `planFeedback` (cardReplies.ts):
 * a turn parked on a card takes no message, so words sent as one would wait behind the card they were meant for.
 */
object OwnWords {
    /** Whether [kind] is answered in the reader's own words; a permission or an offer takes only its presses. */
    fun answers(kind: CardRowKind): Boolean = kind == CardRowKind.Question || kind == CardRowKind.Plan || kind == CardRowKind.PageAsk

    /** [text] and the staged [files], which an answer carries as the workspace paths it mentions; null with neither. */
    fun said(text: String, files: List<String>): String? =
        (listOf(text.trim()) + files.map { "@$it" }).filter(String::isNotEmpty).joinToString("\n").ifEmpty { null }

    /**
     * What [text] and [files] answer [ask] with: a question's every ask, since the words are one reply to the card; a
     * page's answer, as the JSON it takes; a plan's notes, which keep it planning and never approve it. Null with nothing
     * said, or for a card words do not answer.
     */
    fun answer(ask: AskCard, text: String, files: List<String>): CardAnswer? {
        val said = said(text, files) ?: return null
        val id = ask.card.requestId
        return when (ask.card.kind) {
            CardRowKind.Question -> CardAnswer.Question(CardAnswerQuestionInner(id, HashMap(ask.card.questions.associate { it.question to listOf(said) }), false))
            CardRowKind.Plan -> CardAnswer.Plan(CardAnswerPlanInner(id, approve = false, feedback = said))
            CardRowKind.PageAsk -> CardAnswer.Page(CardAnswerPageInner(id, value = JsonPrimitive(said).toString(), cancelled = false))
            else -> null
        }
    }
}
