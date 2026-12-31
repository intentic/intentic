package dev.intentic.app.push

import dev.intentic.app.R
import dev.intentic.app.boardCard
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPermissionInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.PermissionDecision
import dev.intentic.app.state.Vocabulary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The buttons a notification offers for each kind of ask, and for news (redesign area 7). */
class OffersTest {
    private fun notice(tag: String, waiting: Boolean = true, agent: String? = "cnv_1") =
        Notice(tag = tag, sandbox = "sbx", title = "Pick the checkout flow", body = "Which checkout?", url = agent?.let { "/?conversation=$it" }, waiting = waiting, silent = false)

    private fun ask(kind: CardRowKind, id: String = "req_1", questions: List<CardQuestion> = emptyList()) =
        AskCard(index = 3u, card = CardRow(kind = kind, requestId = id, pending = true, questions = questions), label = "Ask", alwaysAsks = false)

    private fun question(vararg options: String, multi: Boolean = false) =
        CardQuestion(question = "Which checkout should annual plans use?", multiSelect = multi, options = options.map { CardOption(label = it, shown = it.removeSuffix(" (Recommended)")) })

    private fun moves(offer: Offer) = offer.acts.map { it.move }

    @Test
    fun anAlertOpensThePageWhoseCardAnswersIt() {
        assertEquals("/agents/cnv_1?view=whole", notice("alert-alr_1").page)
        assertEquals("/workspace", notice("alert-alr_1", agent = null).page)
        // What waits in a conversation the app draws opens there.
        assertNull(notice("awaiting-req_1").page)
    }

    @Test
    fun aQuestionThatFitsOffersItsChoicesThenReplyAsItsOther() {
        val offer = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("Hosted page (Recommended)", "Embedded form")))), null, canLand = true)
        assertEquals(listOf(Move.ANSWER, Move.ANSWER, Move.REPLY), moves(offer))
        assertEquals("Hosted page", offer.acts[0].label.text)
        // The answer names the choice as the card offered it; the notification says it as drawn.
        assertEquals(
            CardAnswer.Question(CardAnswerQuestionInner("req_1", hashMapOf("Which checkout should annual plans use?" to listOf("Hosted page (Recommended)")), cancelled = false)),
            offer.acts[0].answer,
        )
        assertEquals(Words(R.string.shell_phone_notifications_answered_with, arg = "Hosted page"), offer.acts[0].settled)
        assertEquals("Which checkout should annual plans use?", offer.acts[2].question)
        assertEquals("req_1", offer.acts[2].requestId)
    }

    @Test
    fun aQuestionThatDoesNotFitOpensAndStillTakesWords() {
        val three = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("A", "B", "C")))), null, canLand = true)
        assertEquals(listOf(Move.OPEN, Move.REPLY), moves(three))
        val long = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("Stripe's hosted checkout page", "No")))), null, canLand = true)
        assertEquals(listOf(Move.OPEN, Move.REPLY), moves(long))
        val many = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("A", "B"), question("C", "D")))), null, canLand = true)
        assertEquals(listOf(Move.OPEN), moves(many))
    }

    @Test
    fun aQuestionThatAsksForASecretOnlyOpens() {
        val secret = question("A", "B").copy(secret = true)
        assertEquals(listOf(Move.OPEN), moves(Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(secret))), null, canLand = true)))
    }

    @Test
    fun choicesWithNoButtonAreReadOpenedOut() {
        val three = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("A (Recommended)", "B", "C")))), null, canLand = true)
        assertEquals("Which checkout should annual plans use?\n• A\n• B\n• C", three.whole)
        assertNull(Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("A", "B")))), null, canLand = true).whole)
        val plan = ask(CardRowKind.Plan).copy(body = "1. Add deletedAt\n2. Filter queries")
        assertEquals("1. Add deletedAt\n2. Filter queries", Offers.of(notice("awaiting-req_1"), listOf(plan), null, canLand = true).whole)
    }

    @Test
    fun aCommandIsAllowedOnlyWhereAllOfItCanBeRead() {
        fun offer(command: String) = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Permission).copy(label = "Run a command?", program = command)), null, canLand = true)
        val short = offer("pnpm add stripe@17.4.0")
        assertEquals(listOf(Move.ANSWER, Move.ANSWER, Move.OPEN), moves(short))
        assertEquals("Run a command?\npnpm add stripe@17.4.0", short.whole)
        for (command in listOf("rm -rf build && " + "x".repeat(Offers.COMMAND), "a\n".repeat(Offers.COMMAND_LINES) + "rm -rf /")) {
            val long = offer(command)
            assertEquals(listOf(Move.ANSWER, Move.OPEN), moves(long))
            assertEquals(Words(R.string.chat_card_status_denied), long.acts[0].settled)
            assertNull(long.whole)
        }
    }

    @Test
    fun whatTellsAnAgentToGoOnAsksForThePhonesLockAndARefusalDoesNot() {
        fun guarded(offer: Offer) = offer.acts.map { it.guarded }
        assertEquals(listOf(true, false, false), guarded(Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Permission)), null, canLand = true)))
        assertEquals(listOf(true, false), guarded(Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Plan)), null, canLand = true)))
        assertEquals(listOf(true, true, true), guarded(Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Question, questions = listOf(question("A", "B")))), null, canLand = true)))
        assertEquals(listOf(true, false), guarded(Offers.of(notice("turn-cnv_1", waiting = false), null, boardCard("cnv_1", status = "ready"), canLand = true)))
        assertEquals(listOf(false, true), guarded(Offers.of(notice("turn-cnv_1", waiting = false), null, null, canLand = true)))
    }

    @Test
    fun aTurnThatEndedIsItsConversations() {
        val card = boardCard("cnv_1", title = "Annual pricing copy")
        assertEquals(card, Offers.of(notice("turn-cnv_1", waiting = false), null, card, canLand = true).turn)
        // A mention says who and where already, and the assistant's words are its own.
        assertNull(Offers.of(notice("mention-cnv_1", waiting = false), null, card, canLand = true).turn)
        assertNull(Offers.of(notice("turn-home-1a2b", waiting = false, agent = "home-1a2b"), null, card, canLand = true).turn)
    }

    @Test
    fun aNoticeAboutNoConversationOpensItsPage() {
        assertEquals("/devices", notice("computer-away-rog").copy(url = "/s/acme-zi4n3i/devices").page)
        assertNull(notice("awaiting-req_1").page)
        assertNull(notice("computer-away-rog").copy(url = "/").page)
    }

    @Test
    fun aPlanIsApprovedOrRead() {
        val offer = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Plan)), null, canLand = true)
        assertEquals(listOf(Move.ANSWER, Move.OPEN), moves(offer))
        assertEquals(CardAnswer.Plan(CardAnswerPlanInner("req_1", approve = true)), offer.acts[0].answer)
        assertEquals(R.string.shell_phone_notifications_read_plan, offer.acts[1].label.res)
    }

    @Test
    fun aPermissionIsAllowedOnceDeniedOrOpened() {
        val offer = Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.Permission)), null, canLand = true)
        assertEquals(listOf(Move.ANSWER, Move.ANSWER, Move.OPEN), moves(offer))
        assertEquals(CardAnswer.Permission(CardAnswerPermissionInner("req_1", PermissionDecision.Once)), offer.acts[0].answer)
        // Deny refuses this one call and lets the turn go on, as the board's Skip.
        assertEquals(CardAnswer.Permission(CardAnswerPermissionInner("req_1", PermissionDecision.Deny, feedback = dev.intentic.app.conversation.AskCardView.SKIP_FEEDBACK)), offer.acts[1].answer)
        assertEquals(Words(R.string.chat_card_status_denied), offer.acts[1].settled)
    }

    @Test
    fun theAskTheTagNamesIsAnsweredAndOneNoLongerWaitingIsSettled() {
        val asks = listOf(ask(CardRowKind.Plan, id = "req_0"), ask(CardRowKind.Permission, id = "req_1"))
        assertEquals(listOf(Move.ANSWER, Move.ANSWER, Move.OPEN), moves(Offers.of(notice("awaiting-req_1"), asks, null, canLand = true)))
        assertTrue(Offers.of(notice("awaiting-req_9"), asks, null, canLand = true).settled)
        // A card the daemon could not read is tagged by its conversation: the first ask stands for it.
        assertEquals(listOf(Move.ANSWER, Move.OPEN), moves(Offers.of(notice("awaiting-cnv_1"), asks, null, canLand = true)))
        // Not read: the one press that always works, and nothing settled.
        assertEquals(Offers.OPEN_ONLY, Offers.of(notice("awaiting-req_1"), null, null, canLand = true))
    }

    @Test
    fun workReadyToLandIsLandedOrReviewed() {
        val ready = boardCard("cnv_1", status = "ready", title = "Annual pricing copy")
        val offer = Offers.of(notice("turn-cnv_1", waiting = false), null, ready, canLand = true)
        assertEquals(listOf(Move.LAND, Move.REVIEW), moves(offer))
        assertEquals(ready, offer.ready)
        assertEquals(listOf(R.string.agents_words_land_now, R.string.shared_review), offer.acts.map { it.label.res })
        // Who may not land it is told the news, and may answer it.
        assertEquals(listOf(Move.OPEN, Move.REPLY), moves(Offers.of(notice("turn-cnv_1", waiting = false), null, ready, canLand = false)))
    }

    @Test
    fun aHandsOffSandboxOffersItInPlainWordsAndLeavesWhatIsKeptSeparate() {
        val ready = boardCard("cnv_1", status = "ready", title = "Annual pricing copy")
        val offer = Offers.of(notice("turn-cnv_1", waiting = false), null, ready, canLand = true, words = Vocabulary.MAKER)
        assertEquals(listOf(Move.LAND, Move.REVIEW), moves(offer))
        assertEquals(listOf(R.string.views_vocabulary_accept, R.string.views_vocabulary_look), offer.acts.map { it.label.res })
        assertEquals(Words(R.string.views_vocabulary_accepted), offer.acts[0].settled)
        // A person told this work to stay where it is: its turn's end is news, and nobody is asked to take it.
        val kept = Offers.of(notice("turn-cnv_1", waiting = false), null, ready.copy(keptSeparate = true), canLand = true, words = Vocabulary.MAKER)
        assertEquals(listOf(Move.OPEN, Move.REPLY), moves(kept))
        assertNull(kept.ready)
    }

    @Test
    fun anythingElseOpens() {
        val reply = Offers.of(notice("turn-cnv_1", waiting = false), null, boardCard("cnv_1"), canLand = true)
        assertEquals(listOf(Move.OPEN, Move.REPLY), moves(reply))
        assertNull(reply.acts[1].question)
        assertEquals(listOf(Move.OPEN), moves(Offers.of(notice("need-n1"), null, null, canLand = true)))
        assertEquals(listOf(Move.OPEN), moves(Offers.of(notice("disk-low", waiting = false, agent = null), null, null, canLand = true)))
        assertEquals(listOf(Move.OPEN), moves(Offers.of(notice("awaiting-req_1"), listOf(ask(CardRowKind.BrowserHelp)), null, canLand = true)))
    }

    @Test
    fun whatTheAssistantSaysIsAMessageToAnswer() {
        val spoken = notice("turn-home-1a2b", waiting = false, agent = "home-1a2b")
        assertTrue(spoken.assistant)
        // Never work to land, whatever a card of its conversation says, even to somebody who lands the rest.
        val offer = Offers.of(spoken, null, boardCard("home-1a2b", status = "ready"), canLand = true)
        assertEquals(listOf(Move.OPEN, Move.REPLY), moves(offer))
        assertNull(offer.ready)
        // One id in every sandbox the user has, so the sandbox tells two assistants' messages apart.
        assertEquals("turn-home-1a2b@sbx", spoken.key)
        assertEquals(Notice.assistantKey("home-1a2b", "sbx"), spoken.key)
        assertNotEquals(spoken.key, spoken.copy(sandbox = "other").key)
        // An ask of its is a waiting notification like any agent's, and every other agent's news stays news.
        assertEquals(false, notice("awaiting-req_1", agent = "home-1a2b").assistant)
        assertEquals("turn-cnv_1", notice("turn-cnv_1", waiting = false).key)
    }

    @Test
    fun theSummaryOfWhatFinishedIsItsSandboxsAndOnlyOpens() {
        val summary = notice(Notice.FINISHED, waiting = false).copy(quiet = true)
        assertTrue(summary.summary)
        // Every sandbox writes its own under the one tag.
        assertEquals(Notice.summaryKey("sbx"), summary.key)
        assertNotEquals(summary.key, summary.copy(sandbox = "other").key)
        // It counts several chats: a reply, or a landing, would be to the one it opens on.
        assertEquals(Offers.OPEN_ONLY, Offers.of(summary, null, boardCard("cnv_1", status = "ready"), canLand = true))
        assertEquals(false, notice("turn-cnv_1", waiting = false).summary)
    }

    @Test
    fun aQuietNoticeIsShownWithItsButtonsNotTakenAway() {
        assertEquals(false, notice(Notice.FINISHED, waiting = false).copy(quiet = true).withdrawn)
        val ask = notice("awaiting-req_1").copy(quiet = true)
        assertEquals(false, ask.withdrawn)
        val asks = listOf(ask(CardRowKind.Question, questions = listOf(question("Hosted page", "Embedded form"))))
        assertEquals(moves(Offers.of(ask.copy(quiet = false), asks, null, canLand = true)), moves(Offers.of(ask, asks, null, canLand = true)))
    }

    @Test
    fun aNoticeReadsItsAgentAndWhetherItIsWithdrawn() {
        assertEquals("cnv 1", Notice.conversationOf("/s/acme-shop-zi4n3i?conversation=cnv%201&need=n1"))
        assertNull(Notice.conversationOf("/s/acme/workspace"))
        assertNull(Notice.conversationOf(null))
        assertTrue(notice("awaiting-req_1", waiting = false).withdrawn)
        assertTrue(notice("need-n1", waiting = false).withdrawn)
        assertEquals(false, notice("turn-cnv_1", waiting = false).withdrawn)
        // Whatever else stopped waiting comes back under its tag silent: an alert over, a computer back.
        assertTrue(notice("alert-a1", waiting = false).copy(silent = true).withdrawn)
        assertTrue(notice("computer-away-rog", waiting = false, agent = null).copy(silent = true).withdrawn)
        assertEquals(false, notice("computer-away-rog", agent = null).withdrawn)
        assertEquals("req_1", notice("awaiting-req_1").asked)
    }
}
