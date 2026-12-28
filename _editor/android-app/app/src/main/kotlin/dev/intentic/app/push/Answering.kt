package dev.intentic.app.push

import dev.intentic.app.R
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestAnswerInner
import dev.intentic.app.core.RequestLandInner
import dev.intentic.app.core.RequestNotifyMessageInner

/** A press on one of a notification's answers, as the receiver gets it: the notification, the button, a Reply's words. */
data class Press(val notice: Notice, val act: Act, val text: String? = null)

/** How a press ended, for the notification to say. */
sealed interface Settled {
    /** It went through: the notification says [words] for a moment, then goes. */
    data class Answered(val words: Words) : Settled

    /** It did not: the notification says [why], with the core's [detail], and keeps Open. */
    data class Failed(val why: Words, val detail: String?) : Settled

    /** Someone answered it first (the board, the web): the notification goes at once. */
    data object Gone : Settled
}

/**
 * What a notification's answer does once pressed (redesign area 7): one request to the core, for the sandbox and agent
 * the notification names, and what its outcome means for the notification. Kept apart from the receiver so its paths
 * are tested without Android: [send] is `Calls.send` once the core has started, [later] the main thread's timer.
 */
class Answering(
    private val send: (Request, (Outcome) -> Unit) -> Unit,
    private val later: (Long, () -> Unit) -> Unit,
    private val deadline: Long = DEADLINE_MS,
) {
    /** Runs [press] and calls [done] once, with its outcome, or with a failure when the core says nothing in time. */
    fun run(press: Press, done: (Settled) -> Unit) {
        val request = request(press) ?: return done(Settled.Failed(failedWords(press), null))
        var over = false
        val finish = { settled: Settled ->
            if (!over) {
                over = true
                done(settled)
            }
        }
        later(deadline) { finish(Settled.Failed(failedWords(press), null)) }
        send(request) { outcome -> finish(settle(press, outcome)) }
    }

    companion object {
        /**
         * Under the ten seconds a broadcast's `goAsync` may hold before Android calls it unresponsive. The core's start
         * is about 5 ms; the rest is the daemon's answer, minting a session first in a core a notification woke.
         */
        const val DEADLINE_MS = 9_000L

        /** The daemon's word for an ask it no longer holds: answered elsewhere, or its turn ended. */
        const val NOT_FOUND = "NOT_FOUND"
        const val LAND_REFUSED = "LAND_REFUSED"

        /** The core request a press makes, or none when it makes none (Open and Review are the activity's). */
        fun request(press: Press): Request? {
            val notice = press.notice
            val act = press.act
            return when (act.move) {
                Move.ANSWER -> act.answer?.let { Request.Answer(RequestAnswerInner(it, notice.sandbox)) }
                Move.LAND -> notice.agent?.let { Request.Land(RequestLandInner(it, notice.sandbox)) }
                Move.REPLY -> {
                    val text = press.text?.trim()?.takeIf(String::isNotEmpty) ?: return null
                    val question = act.question
                    val id = act.requestId
                    when {
                        // The person's own words for the one question: its Other, as the card's text field sends them.
                        question != null && id != null ->
                            Request.Answer(RequestAnswerInner(CardAnswer.Question(CardAnswerQuestionInner(id, hashMapOf(question to listOf(text)), cancelled = false)), notice.sandbox))
                        else -> notice.agent?.let { Request.NotifyMessage(RequestNotifyMessageInner(notice.sandbox, it, text)) }
                    }
                }
                Move.OPEN, Move.REVIEW -> null
            }
        }

        fun settle(press: Press, outcome: Outcome): Settled =
            when (outcome) {
                is Outcome.Done, is Outcome.Sent -> Settled.Answered(settledWords(press))
                is Outcome.Failed -> when {
                    outcome.content.code == NOT_FOUND && press.act.move != Move.LAND && !isMessage(press) -> Settled.Gone
                    // The files that would not merge, by name: what the reader can act on.
                    outcome.content.code == LAND_REFUSED ->
                        if (press.act.words.plain) Settled.Failed(Words(press.act.words.couldntLand), outcome.content.message)
                        else Settled.Failed(Words(R.string.agents_agent_status_couldnt_land, arg = outcome.content.message), null)
                    else -> Settled.Failed(failedWords(press), firstLine(outcome.content.message))
                }
                else -> Settled.Answered(settledWords(press))
            }

        private fun isMessage(press: Press) = press.act.move == Move.REPLY && press.act.question == null

        private fun settledWords(press: Press): Words {
            if (press.act.move != Move.REPLY) return press.act.settled ?: Words(R.string.chat_card_status_answered)
            val text = press.text?.trim().orEmpty()
            return if (isMessage(press)) Words(R.string.shell_phone_notifications_sent_with, arg = text)
            else Words(R.string.shell_phone_notifications_answered_with, arg = text)
        }

        private fun failedWords(press: Press): Words =
            when {
                press.act.move == Move.LAND -> Words(R.string.agents_agent_card_couldnt_send_land_request)
                isMessage(press) -> Words(R.string.sandbox_messages_composer_failed)
                else -> Words(R.string.chat_seal_asks_failed)
            }

        private fun firstLine(message: String): String? = message.lineSequence().firstOrNull()?.trim()?.take(160)?.ifBlank { null }
    }
}
