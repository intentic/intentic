package dev.intentic.app.push

import dev.intentic.app.R
import dev.intentic.app.conversation.AskCardView
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardAnswerPermissionInner
import dev.intentic.app.core.CardAnswerPlanInner
import dev.intentic.app.core.CardAnswerQuestionInner
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.PermissionDecision
import java.net.URI
import java.net.URLDecoder

/**
 * A notification as the relay's message and the daemon's words make it (redesign area 7): `tag` is the daemon's
 * (`awaiting-<request>`, `need-<id>`, `turn-<conversation>`, `mention-<conversation>`, ...), `agent` the conversation
 * its in-app path names, and `waiting` that the agent is parked on the person. `assistant` is the person's own
 * assistant speaking (`turn-home-…`): its title and body are the whole message, not news of a turn that ended.
 */
data class Notice(
    val tag: String,
    val sandbox: String,
    val title: String,
    val body: String,
    val url: String?,
    val waiting: Boolean,
    val silent: Boolean,
) {
    val agent: String? get() = conversationOf(url)

    /** The card an `awaiting-` tag names: its request, or the conversation when the daemon could not read the card. */
    val asked: String? get() = tag.removePrefix(AWAITING).takeIf { tag.startsWith(AWAITING) }

    /**
     * The daemon's withdrawal: an ask that stopped waiting is sent again under its own tag without the flag that keeps it
     * (`awaitingResolved`, `needResolved`), to replace what the lock screen showed. Here it only takes it away.
     */
    val withdrawn: Boolean get() = !waiting && (tag.startsWith(AWAITING) || tag.startsWith(NEED))

    val assistant: Boolean get() = tag.startsWith(TURN + HOME)

    /**
     * What Android tells this notification from the others by. The daemon's tag, but for the assistant's: a person's
     * conversation with it has one id in every sandbox they have, so the sandbox is part of the name there.
     */
    val key: String get() = if (assistant) "$tag@$sandbox" else tag

    companion object {
        const val AWAITING = "awaiting-"
        const val NEED = "need-"
        const val TURN = "turn-"

        /** What the id of a person's conversation with their assistant starts with (`conversation-ids.ts` `HOME_PREFIX`). */
        const val HOME = "home-"

        /** The [key] of what the assistant said in [agent]. */
        fun assistantKey(agent: String, sandbox: String): String = "$TURN$agent@$sandbox"

        /** `conversation` from an in-app path (`/?conversation=<id>`, `/s/<sandbox>?conversation=<id>&need=<id>`). */
        fun conversationOf(url: String?): String? {
            val query = url?.let { runCatching { URI("https://app$it").rawQuery }.getOrNull() } ?: return null
            return query.split('&').firstNotNullOfOrNull { pair ->
                val (name, value) = pair.split('=', limit = 2).let { it[0] to it.getOrNull(1) }
                if (name == "conversation" && !value.isNullOrEmpty()) URLDecoder.decode(value, "UTF-8") else null
            }
        }
    }
}

/** What a press says, before it is said: a string of the app's, with its one argument, or the card's own words. */
data class Words(val res: Int = 0, val arg: String? = null, val text: String? = null)

/** What a notification's button does. */
enum class Move {
    /** Answers the card with [Act.answer], from the receiver. */
    ANSWER,

    /** Lands the agent's work, from the receiver. */
    LAND,

    /** Free words: a question's Other when [Act.question] names it, else a message to the agent. From the receiver. */
    REPLY,

    /** Opens the conversation (or the notification's own page). */
    OPEN,

    /** Opens the agent's changes. */
    REVIEW,
}

/** One button: its words, what it does, and what the notification says once it went through. */
data class Act(
    val move: Move,
    val label: Words,
    val answer: CardAnswer? = null,
    /** [Move.REPLY] as a question's Other: the question its words answer, by its text, and the card's request. */
    val question: String? = null,
    val requestId: String? = null,
    /** What the notification says once the press went through; a Reply's says its words. */
    val settled: Words? = null,
)

/**
 * What a notification offers once what it is about has been read: its buttons, or that it is settled already (an ask
 * answered elsewhere before the message arrived), and the card when its work is ready to land, which it is reworded for.
 */
data class Offer(val acts: List<Act>, val settled: Boolean = false, val ready: BoardCard? = null)

/**
 * The buttons a notification shows (the approved mock's "Answer from the shade"), from the asks its agent waits on
 * (`PendingAsks`) and its card (`NotifyCard`):
 * - a question that fits: up to two of its choices, then Reply, whose words answer as its Other;
 * - a plan: Approve, Read plan; a permission: Allow once, Deny, Open;
 * - work ready to land: Land now, Review;
 * - news about an agent, and what the assistant says: Open, Reply, whose words go to it as a message; anything else:
 *   Open.
 * Android shows three buttons at most, which is why a question of three choices opens instead.
 */
object Offers {
    /** A choice fits on a button at this length, and two of them beside Reply together at [BOTH]. */
    const val CHOICE = 24
    const val BOTH = 36

    /** Before anything is read, and when the reads fail: the one press that always works. */
    val OPEN_ONLY = Offer(listOf(open()))

    /**
     * `asks` absent: not read (or the read failed); `card` absent: not read, or the daemon lists no such live agent.
     * `canLand`: the reader may land work in this sandbox (the web's `canShip`, maintainer and up).
     */
    fun of(notice: Notice, asks: List<AskCard>?, card: BoardCard?, canLand: Boolean): Offer {
        val asked = notice.asked
        if (asked != null) {
            if (asks == null) return OPEN_ONLY
            val ask = asks.firstOrNull { it.card.requestId == asked }
                ?: asks.firstOrNull().takeIf { asked == notice.agent }
                // Read, and not among what waits: answered before this message came.
                ?: return Offer(emptyList(), settled = true)
            return Offer(forAsk(ask))
        }
        if (notice.tag.startsWith(Notice.NEED)) return OPEN_ONLY
        if (card != null && canLand && !notice.assistant && !card.archived && card.status == READY) {
            val land = Act(Move.LAND, Words(R.string.agents_words_land_now), settled = Words(R.string.agents_agent_status_landed))
            return Offer(listOf(land, Act(Move.REVIEW, Words(R.string.shared_review))), ready = card)
        }
        if (notice.agent != null && !notice.waiting) return Offer(listOf(open(), Act(Move.REPLY, Words(R.string.shell_phone_notifications_reply))))
        return OPEN_ONLY
    }

    private fun forAsk(ask: AskCard): List<Act> {
        val id = ask.card.requestId
        return when (ask.card.kind) {
            CardRowKind.Question -> {
                val question = ask.card.questions.singleOrNull() ?: return listOf(open())
                val reply = Act(Move.REPLY, Words(R.string.shell_phone_notifications_reply), question = question.question, requestId = id)
                if (!fits(question.multiSelect, question.options)) return listOf(open(), reply)
                question.options.map { option ->
                    val shown = shown(option)
                    Act(
                        Move.ANSWER,
                        Words(text = shown),
                        answer = CardAnswer.Question(CardAnswerQuestionInner(id, hashMapOf(question.question to listOf(option.label)), cancelled = false)),
                        settled = Words(R.string.shell_phone_notifications_answered_with, arg = shown),
                    )
                } + reply
            }
            CardRowKind.Plan -> listOf(
                Act(
                    Move.ANSWER,
                    Words(R.string.ui_action_approve),
                    answer = CardAnswer.Plan(CardAnswerPlanInner(id, approve = true)),
                    settled = Words(R.string.chat_card_status_approved),
                ),
                open(Words(R.string.shell_phone_notifications_read_plan)),
            )
            CardRowKind.Permission -> listOf(
                Act(
                    Move.ANSWER,
                    Words(R.string.chat_chat_message_view_allow_once),
                    answer = CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Once)),
                    settled = Words(R.string.chat_card_status_allowed),
                ),
                Act(
                    Move.ANSWER,
                    Words(R.string.processes_action_deny),
                    answer = CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Deny, feedback = AskCardView.SKIP_FEEDBACK)),
                    settled = Words(R.string.chat_card_status_denied),
                ),
                open(),
            )
            // A hand-over, an offer, a page: answered where it can be seen whole.
            else -> listOf(open())
        }
    }

    private fun fits(multiSelect: Boolean, options: List<CardOption>): Boolean {
        if (multiSelect || options.isEmpty() || options.size > 2) return false
        val lengths = options.map { shown(it).length }
        return lengths.all { it <= CHOICE } && lengths.sum() <= BOTH
    }

    private fun shown(option: CardOption): String = option.shown ?: option.label

    private fun open(label: Words = Words(R.string.ui_action_open)) = Act(Move.OPEN, label)

    /** The daemon's status word for work ready to land (the board's Land now reads the same). */
    const val READY = "ready"
}
