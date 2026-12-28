package dev.intentic.app.conversation

import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPageInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OwnWordsTest {
    @Test
    fun wordsAnswerEveryAskOfAQuestion() {
        assertEquals(
            CardAnswer.Question(CardAnswerQuestionInner("r1", HashMap(mapOf("Which?" to listOf("both"), "When?" to listOf("both"))), false)),
            OwnWords.answer(ask(CardRowKind.Question, "Which?", "When?"), " both ", emptyList()),
        )
    }

    @Test
    fun wordsKeepAPlanPlanningAndNeverApproveIt() {
        assertEquals(
            CardAnswer.Plan(CardAnswerPlanInner("r1", approve = false, feedback = "Test it first\n@records/a.png")),
            OwnWords.answer(ask(CardRowKind.Plan), "Test it first", listOf("records/a.png")),
        )
    }

    @Test
    fun aPageIsAnsweredInTheJsonItReads() {
        assertEquals(
            CardAnswer.Page(CardAnswerPageInner("r1", value = "\"say \\\"hi\\\"\"", cancelled = false)),
            OwnWords.answer(ask(CardRowKind.PageAsk), "say \"hi\"", emptyList()),
        )
    }

    @Test
    fun nothingSaidAnswersNothingAndAPermissionTakesOnlyItsPresses() {
        assertNull(OwnWords.answer(ask(CardRowKind.Question, "Which?"), "  ", emptyList()))
        assertNull(OwnWords.answer(ask(CardRowKind.Permission), "yes", emptyList()))
    }

    @Test
    fun aQuestionThatAsksForASecretIsNotAnsweredFromTheComposer() {
        fun card(secret: Boolean) = ask(CardRowKind.Question, "Which?", "The password?").card.let { card ->
            card.copy(questions = card.questions.mapIndexed { at, one -> one.copy(secret = secret && at == 1) })
        }
        assertFalse(OwnWords.answers(card(secret = true), secrets = true))
        // Where none may be given, its words are all there is.
        assertTrue(OwnWords.answers(card(secret = true), secrets = false))
        assertTrue(OwnWords.answers(card(secret = false), secrets = true))
        assertFalse(OwnWords.answers(ask(CardRowKind.Permission).card, secrets = false))
    }

    private fun ask(kind: CardRowKind, vararg questions: String) = AskCard(
        index = 0u,
        card = CardRow(kind = kind, requestId = "r1", pending = true, questions = questions.map { CardQuestion(it, multiSelect = false, options = emptyList()) }),
        label = "",
        alwaysAsks = false,
    )
}
