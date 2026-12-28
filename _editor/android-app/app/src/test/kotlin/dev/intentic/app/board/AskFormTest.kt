package dev.intentic.app.board

import dev.intentic.app.boardCard
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.Standing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class AskFormTest {
    private fun option(label: String, recommended: Boolean? = null) = CardOption(label = label, shown = label, recommended = recommended)

    private fun question(inline: Boolean, vararg options: CardOption) =
        BoardAsk(kind = CardRowKind.Question, requestId = "r1", title = "Which checkout?", options = options.toList(), inline = inline, steps = emptyList())

    private fun waiting(ask: BoardAsk?, standing: Standing? = Standing.Question): BoardCard =
        boardCard("a1", BoardLane.Attention, status = "awaiting").copy(standing = standing, ask = ask)

    private val always: (BoardAsk) -> Boolean = { true }
    private val never: (BoardAsk) -> Boolean = { false }

    @Test
    fun aQuestionTheCoreMarksInlineIsAnsweredOnTheCardOnlyWhereItsChoicesFitOneRow() {
        val ask = question(true, option("Hosted page", recommended = true), option("Embedded form"))
        assertEquals(AskForm.Choices("r1", "Which checkout?", ask.options, accent = 0), askForm(waiting(ask), fits = always))
        // Too wide for this card: the question and Answer, which opens the sheet.
        assertEquals(AskForm.Sheet("Which checkout?"), askForm(waiting(ask), fits = never))
        // Not inline (several questions, several picks, long choices): the sheet, whatever the width.
        assertEquals(AskForm.Sheet("Which checkout?"), askForm(waiting(question(false, option("A"), option("B"))), fits = always))
        assertEquals(AskForm.Sheet("Which checkout?"), askForm(waiting(question(true)), fits = always))
    }

    @Test
    fun choicesFitWhenTheyAndOtherAndTheirGapsAreNoWiderThanTheRoom() {
        // 100 + 120, Other 50, two gaps of 8 = 286.
        assertTrue(fitsOneRow(listOf(100f, 120f), other = 50f, gap = 8f, room = 286f))
        assertFalse(fitsOneRow(listOf(100f, 120f), other = 50f, gap = 8f, room = 285f))
        assertTrue(fitsOneRow(listOf(100f, 100f, 100f), other = 50f, gap = 8f, room = 374f))
        assertFalse(fitsOneRow(listOf(100f, 100f, 100f), other = 50f, gap = 8f, room = 373f))
    }

    @Test
    fun theAccentGoesToTheFirstRecommendedChoiceAndToNoneWhereNoneIs() {
        assertEquals(1, accentOf(listOf(option("A"), option("B", true), option("C", true))))
        assertNull(accentOf(listOf(option("A"), option("B", false))))
        val plain = question(true, option("A"), option("B"))
        assertNull((askForm(waiting(plain), fits = always) as AskForm.Choices).accent)
    }

    @Test
    fun aPlanAPermissionAndTheRestTakeTheirOwnForms() {
        val plan = BoardAsk(kind = CardRowKind.Plan, requestId = "p", title = "Soft deletes", options = emptyList(), inline = false, steps = listOf("one", "two", "three"))
        assertEquals(AskForm.Plan("p", listOf("one", "two", "three")), askForm(waiting(plan, Standing.ApprovalNeeded), fits = always))
        val permission = BoardAsk(kind = CardRowKind.Permission, requestId = "x", title = "Run a command", options = emptyList(), inline = false, steps = emptyList(), program = "pnpm test")
        assertEquals(AskForm.Permission("x", "Run a command", "pnpm test"), askForm(waiting(permission, Standing.Permission), fits = always))
        // An offer the board holds no compact ask for: what a read said of it, and Answer into its conversation.
        assertEquals(AskForm.Other("Use the Stripe test account"), askForm(waiting(null, Standing.SetupNeeded), words = "Use the Stripe test account", fits = always))
        assertEquals(AskForm.Other(null), askForm(waiting(null, Standing.WaitingOn), fits = always))
        // A question the board has not read yet still opens the sheet.
        assertEquals(AskForm.Sheet(null), askForm(waiting(null, Standing.Question), fits = always))
    }

    @Test
    fun aCardThatDoesNotItselfWaitCarriesNoAnswer() {
        assertNull(askForm(waiting(null, Standing.Error), fits = always))
        assertNull(askForm(waiting(null, null), fits = always))
        // Its rider calls the reader through it: the rider's own row answers.
        assertNull(askForm(waiting(null, Standing.Permission).copy(familyCalls = 1u), fits = always))
        assertNull(askForm(waiting(question(true, option("A")), Standing.Question).copy(archived = true), fits = always))
    }

    @Test
    fun aCardWhoseTurnIsOverStillHasThePressTheWebsCardHas() {
        // What its last turn asked as it closed is answered in its chat; a refused land is read in the changes.
        val closed = waiting(null, Standing.LeftOpen).copy(asked = "Retire deleted users after 30 days?")
        assertEquals(AskForm.Other("Retire deleted users after 30 days?"), askForm(closed, fits = always))
        assertEquals(AskForm.Report, askForm(waiting(null, Standing.LandConflict), fits = always))
        assertEquals(AskForm.Report, askForm(waiting(null, Standing.Edits), fits = always))
        // None of them is in the sheet's queue, which reads the asks of a turn that waits.
        assertFalse(waits(closed))
        assertNull(askForm(closed.copy(archived = true), fits = always))
        assertNull(askForm(closed.copy(familyCalls = 1u), fits = always))
    }

    @Test
    fun anAskAnsweredHereLeavesItsCardUntilTheCoreNamesAnother() {
        val ask = question(true, option("A"), option("B"))
        assertNull(askForm(waiting(ask), answered = "r1", fits = always))
        // The core has cleared it but the roster still says Question: nothing, not a fresh Answer.
        assertNull(askForm(waiting(null, Standing.Question), answered = "r1", fits = always))
        assertTrue(stillAnswered(waiting(null, Standing.Question), "r1"))
        assertTrue(stillAnswered(waiting(ask), "r1"))
        // A new ask, or the card moved on: the answered one is forgotten, and the new ask shows.
        val next = ask.copy(requestId = "r2")
        assertFalse(stillAnswered(waiting(next), "r1"))
        assertFalse(stillAnswered(waiting(null, null), "r1"))
        assertFalse(stillAnswered(null, "r1"))
        assertTrue(askForm(waiting(next), answered = "r1", fits = always) is AskForm.Choices)
    }

    @Test
    fun anAnswerWaitsOutItsUndoWindowThenGoesOnce() {
        val hold = AnswerHold(window = 5_000)
        val answer = Answers.approve("p")
        assertNull(hold.hold("a1", "p", answer, now = 1_000))
        assertNull(hold.due(now = 5_999))
        val due = hold.due(now = 6_000)
        assertEquals(Held("a1", "p", answer, until = 6_000), due)
        assertNull(hold.due(now = 7_000))
    }

    @Test
    fun undoTakesTheHeldAnswerBackAndNothingGoes() {
        val hold = AnswerHold(window = 5_000)
        hold.hold("a1", "p", Answers.approve("p"), now = 0)
        assertNull(hold.undo("another"))
        assertEquals("p", hold.undo("p")?.request)
        assertNull(hold.due(now = 10_000))
        assertNull(hold.release())
    }

    @Test
    fun aSecondAnswerSendsTheFirstAtOnceSinceItsUndoHasGone() {
        val hold = AnswerHold(window = 5_000)
        hold.hold("a1", "p", Answers.approve("p"), now = 0)
        val displaced = hold.hold("a2", "x", Answers.permission("x", allow = true), now = 1_000)
        assertEquals("p", displaced?.request)
        assertEquals("x", hold.release()?.request)
        assertNull(hold.held)
    }

    @Test
    fun aCardsPressesAnswerAsTheWebsCardWould() {
        val picked = Answers.choice("r1", "Which checkout?", "Hosted page (Recommended)") as CardAnswer.Question
        assertEquals(mapOf("Which checkout?" to listOf("Hosted page (Recommended)")), picked.content.answers)
        assertFalse(picked.content.cancelled)
        val approved = Answers.approve("p") as CardAnswer.Plan
        assertTrue(approved.content.approve)
        assertNull(approved.content.feedback)
        val denied = Answers.permission("x", allow = false) as CardAnswer.Permission
        assertSame(dev.intentic.app.core.PermissionDecision.Deny, denied.content.decision)
        // The web's Skip, as the notification's Deny: that one call refused, the turn left to go on.
        assertEquals(dev.intentic.app.conversation.AskCardView.SKIP_FEEDBACK, denied.content.feedback)
    }

    @Test
    fun theChipIsLeftOffWhereTheCardSaysTheSameUnderIt() {
        fun shown(card: BoardCard, form: AskForm? = null, settled: Boolean = false) = CardWords.chipShown(card, form, settled)
        val asking = waiting(question(true, option("A")))
        assertFalse(shown(asking, askForm(asking, fits = always)))
        assertFalse(shown(asking, AskForm.Sheet("Which checkout?")))
        // The press names what it waits for: Answer, Set up. What blocked a land does not say it clashed, and a hand-off has none.
        assertFalse(shown(asking, AskForm.Sheet(null)))
        assertFalse(shown(waiting(null, Standing.SetupNeeded), AskForm.Other("Use the Stripe test account")))
        assertTrue(shown(waiting(null, Standing.LandConflict), AskForm.Report))
        assertTrue(shown(waiting(null, Standing.WaitingOn), AskForm.Other(null)))
        // Pressed here: over, before the core says so. What its family asks still stands.
        assertFalse(shown(asking, settled = true))
        assertTrue(shown(asking.copy(familyCalls = 1u), settled = true))
        val failed = waiting(null, Standing.Error)
        assertTrue(shown(failed))
        assertFalse(shown(failed.copy(failure = "Claude Code process exited with code 1")))
        assertTrue(shown(waiting(null, Standing.Stopped).copy(failure = "Stopped by you")))
    }
}
