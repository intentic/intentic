package dev.intentic.app.push

import dev.intentic.app.R
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPermissionInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.core.OutcomeSentInner
import dev.intentic.app.core.PermissionDecision
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestAnswerInner
import dev.intentic.app.core.RequestLandInner
import dev.intentic.app.core.RequestNotifyMessageInner
import dev.intentic.app.state.Vocabulary
import org.junit.Assert.assertEquals
import org.junit.Test

/** A notification's answer from the receiver: answered, failed, answered elsewhere first, or never answered in time. */
class AnsweringTest {
    private val notice = Notice(tag = "awaiting-req_1", sandbox = "sbx", title = "Add Stripe checkout", body = "Run pnpm add stripe?", url = "/?conversation=cnv_1", waiting = true, silent = false)
    private val allow = Act(
        Move.ANSWER,
        Words(R.string.chat_chat_message_view_allow_once),
        answer = CardAnswer.Permission(CardAnswerPermissionInner("req_1", PermissionDecision.Once)),
        settled = Words(R.string.chat_card_status_allowed),
    )

    /** Runs [press] against a core that answers [outcome] (or nothing), and the timer fired when [timesOut]. */
    private fun run(press: Press, outcome: Outcome?, timesOut: Boolean = false): Pair<List<Request>, List<Settled>> {
        val sent = ArrayList<Request>()
        val settled = ArrayList<Settled>()
        var timer: (() -> Unit)? = null
        val answering = Answering(send = { request, answered -> sent.add(request); outcome?.let(answered) }, later = { _, work -> timer = work })
        answering.run(press) { settled.add(it) }
        if (timesOut) timer?.invoke()
        // A late timer after the outcome changes nothing.
        timer?.invoke()
        return sent to settled
    }

    @Test
    fun anAnswerThatWentThroughSaysItsWords() {
        val (sent, settled) = run(Press(notice, allow), Outcome.Done)
        assertEquals(listOf<Request>(Request.Answer(RequestAnswerInner(allow.answer!!, "sbx"))), sent)
        assertEquals(listOf<Settled>(Settled.Answered(Words(R.string.chat_card_status_allowed))), settled)
    }

    @Test
    fun anAnswerTheDaemonRefusedSaysWhy() {
        val (_, settled) = run(Press(notice, allow), Outcome.Failed(OutcomeFailedInner("the sandbox refused: asleep\nmore", null)))
        assertEquals(listOf<Settled>(Settled.Failed(Words(R.string.chat_seal_asks_failed), "the sandbox refused: asleep")), settled)
    }

    @Test
    fun anAskAnsweredElsewhereFirstGoes() {
        val (_, settled) = run(Press(notice, allow), Outcome.Failed(OutcomeFailedInner("no pending permission for that request", "NOT_FOUND")))
        assertEquals(listOf<Settled>(Settled.Gone), settled)
    }

    @Test
    fun aCoreThatSaysNothingInTimeFailsOnce() {
        val (_, settled) = run(Press(notice, allow), null, timesOut = true)
        assertEquals(listOf<Settled>(Settled.Failed(Words(R.string.chat_seal_asks_failed), null)), settled)
    }

    @Test
    fun replyAnswersTheQuestionAsItsOtherOrGoesToTheAgentAsAMessage() {
        val other = Act(Move.REPLY, Words(R.string.shell_phone_notifications_reply), question = "Which checkout?", requestId = "req_1")
        val (sent, settled) = run(Press(notice, other, text = "  Hosted, but keep the coupon field  "), Outcome.Done)
        assertEquals(
            listOf<Request>(Request.Answer(RequestAnswerInner(CardAnswer.Question(CardAnswerQuestionInner("req_1", hashMapOf("Which checkout?" to listOf("Hosted, but keep the coupon field")), cancelled = false)), "sbx"))),
            sent,
        )
        assertEquals(listOf<Settled>(Settled.Answered(Words(R.string.shell_phone_notifications_answered_with, arg = "Hosted, but keep the coupon field"))), settled)

        val news = notice.copy(tag = "turn-cnv_1", waiting = false)
        val message = Act(Move.REPLY, Words(R.string.shell_phone_notifications_reply))
        val (said, done) = run(Press(news, message, text = "Ship it"), Outcome.Sent(OutcomeSentInner("cnv_1", queued = false)))
        assertEquals(listOf<Request>(Request.NotifyMessage(RequestNotifyMessageInner("sbx", "cnv_1", "Ship it"))), said)
        assertEquals(listOf<Settled>(Settled.Answered(Words(R.string.shell_phone_notifications_sent_with, arg = "Ship it"))), done)
        // A message the daemon has no conversation for is a failure to say, not an ask answered elsewhere.
        val (_, refused) = run(Press(news, message, text = "Ship it"), Outcome.Failed(OutcomeFailedInner("gone", "NOT_FOUND")))
        assertEquals(listOf<Settled>(Settled.Failed(Words(R.string.sandbox_messages_composer_failed), "gone")), refused)
    }

    @Test
    fun aLandSaysTheFilesThatWouldNotMerge() {
        val land = Act(Move.LAND, Words(R.string.agents_words_land_now), settled = Words(R.string.agents_agent_status_landed))
        val (sent, settled) = run(Press(notice.copy(tag = "turn-cnv_1"), land), Outcome.Failed(OutcomeFailedInner("src/pricing.ts, src/copy.ts", "LAND_REFUSED")))
        assertEquals(listOf<Request>(Request.Land(RequestLandInner("cnv_1", "sbx"))), sent)
        assertEquals(listOf<Settled>(Settled.Failed(Words(R.string.agents_agent_status_couldnt_land, arg = "src/pricing.ts, src/copy.ts"), null)), settled)
        val (_, landed) = run(Press(notice.copy(tag = "turn-cnv_1"), land), Outcome.Done)
        assertEquals(listOf<Settled>(Settled.Answered(Words(R.string.agents_agent_status_landed))), landed)
        // In a hands-off sandbox's words, the files under them.
        val accept = Act(Move.LAND, Words(R.string.views_vocabulary_accept), words = Vocabulary.MAKER)
        val (_, refused) = run(Press(notice.copy(tag = "turn-cnv_1"), accept), Outcome.Failed(OutcomeFailedInner("src/pricing.ts", "LAND_REFUSED")))
        assertEquals(listOf<Settled>(Settled.Failed(Words(R.string.views_vocabulary_couldnt_accept), "src/pricing.ts")), refused)
    }
}
