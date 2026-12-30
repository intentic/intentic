package dev.intentic.app.conversation

import dev.intentic.app.core.LeftAnswer
import dev.intentic.app.core.LeftItem
import dev.intentic.app.core.LeftKind
import dev.intentic.app.core.LeftPick
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The reader's own answer: words, or a secret's value in their place, which never comes back as words. */
class OwnAnswerTest {
    private val item = LeftItem("i1", "The password of the build machine", LeftKind.Secret, secret = true, ends = false)

    @After
    fun forget() = LeftDrafts.forget("run")

    @Test
    fun wordsBecomeTheValueAndAValueIsDropped() {
        val masked = OwnAnswer(words = "opensesame").turned()
        assertEquals(OwnAnswer(words = "", secret = "opensesame"), masked)
        assertEquals(OwnAnswer(), masked.turned())
    }

    @Test
    fun aFieldWithNothingInItIsNoAnswer() {
        assertFalse(OwnAnswer(secret = " \n").given)
        assertFalse(OwnAnswer(words = " ").given)
        assertTrue(OwnAnswer(secret = "opensesame").given)
        assertFalse(LeftDrafts.Draft(own = OwnAnswer(secret = "")).answered)
    }

    @Test
    fun aSecretIsAnsweredApartFromTheWordsAndNotWithASkip() {
        val draft = LeftDrafts.Draft(pick = LeftPick.Do, own = OwnAnswer(secret = "opensesame\n"))
        assertEquals(LeftAnswer("i1", LeftPick.Do, "", "opensesame\n"), draft.answer(item))
        assertEquals(LeftAnswer("i1", LeftPick.Skip, "", null), draft.copy(pick = LeftPick.Skip).answer(item))
        assertEquals(LeftAnswer("i1", null, "", null), LeftDrafts.Draft(own = OwnAnswer(secret = "")).answer(item))
    }

    @Test
    fun aRefusedAnswerIsStillTheDraftAndPrintedWithoutItsValue() {
        LeftDrafts["run", item] = LeftDrafts.Draft(own = OwnAnswer(secret = "opensesame"))
        val kept = LeftDrafts["run", item]
        assertEquals("opensesame", kept.own.secret)
        assertFalse(kept.toString().contains("opensesame"))
        LeftDrafts.forget("run")
        assertEquals(LeftDrafts.Draft(), LeftDrafts["run", item])
    }
}
