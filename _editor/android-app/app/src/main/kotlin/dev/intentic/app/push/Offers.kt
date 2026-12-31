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
import dev.intentic.app.shell.AlertDesk
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.web.PlaceLink
import java.net.URI
import java.net.URLDecoder

/**
 * A notification as the relay's message and the daemon's words make it (redesign area 7): `tag` is the daemon's
 * (`awaiting-<request>`, `need-<id>`, `turn-<conversation>`, `mention-<conversation>`, ...), `agent` the conversation
 * its in-app path names, and `waiting` that the agent is parked on the person. `assistant` is the person's own
 * assistant speaking (`turn-home-…`): its title and body are the whole message, not news of a turn that ended. `summary`
 * is a sandbox's one word on everything that finished while they were away, written again as more does, and `quiet` that
 * it is shown without a sound: the daemon weighed it as something to find, not to be called for (`push/pace`).
 */
data class Notice(
    val tag: String,
    val sandbox: String,
    val title: String,
    val body: String,
    val url: String?,
    val waiting: Boolean,
    val silent: Boolean,
    val quiet: Boolean = false,
) {
    val agent: String? get() = conversationOf(url)

    /** The card an `awaiting-` tag names: its request, or the conversation when the daemon could not read the card. */
    val asked: String? get() = tag.removePrefix(AWAITING).takeIf { tag.startsWith(AWAITING) }

    /** Whether a card on the board stands for it, whose corner then says when it stops waiting ([Settle]). An alert, a full disk or a computer gone has none. */
    val onCard: Boolean get() = tag.startsWith(AWAITING) || tag.startsWith(NEED)

    /**
     * The daemon's withdrawal: what stopped waiting (an ask answered, an alert over, a computer back) is sent again under
     * its own tag, silent and without the flag that keeps it, to replace what the lock screen showed. Here it only takes
     * it away. Nothing else the daemon sends is silent; an ask is known by its tag too, from before it said so.
     */
    val withdrawn: Boolean get() = !waiting && (silent || onCard)

    /** An agent's alert, which the web's card answers. */
    val alert: Boolean get() = tag.startsWith(ALERT)

    /** The page of its sandbox a press opens, where that is not the conversation as the app draws it; null for the board. */
    val page: String?
        get() = when {
            alert -> AlertDesk.page(agent)
            agent == null -> PlaceLink.pathOf(url)
            else -> null
        }

    val assistant: Boolean get() = tag.startsWith(TURN + HOME)

    val summary: Boolean get() = tag == FINISHED

    /**
     * What Android tells this notification from the others by. The daemon's tag, but for the assistant's and the summary:
     * a person's conversation with it has one id in every sandbox they have, and every sandbox's summary has one tag, so
     * the sandbox is part of the name there.
     */
    val key: String get() = if (assistant || summary) "$tag@$sandbox" else tag

    companion object {
        const val AWAITING = "awaiting-"
        const val NEED = "need-"
        const val TURN = "turn-"
        const val ALERT = "alert-"

        /** The tag of a sandbox's summary (`notifications.ts` `FINISHED_TAG`). */
        const val FINISHED = "finished"

        /** What the id of a person's conversation with their assistant starts with (`conversation-ids.ts` `HOME_PREFIX`). */
        const val HOME = "home-"

        /** The [key] of [sandbox]'s summary. */
        fun summaryKey(sandbox: String): String = "$FINISHED@$sandbox"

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
) {
    /**
     * Android asks for the phone's lock first (12 and up): whatever tells an agent to go on, in the person's name, is not
     * for whoever holds a locked phone. A refusal is: it stops something, and the agent asks again.
     */
    val guarded: Boolean
        get() = when (move) {
            Move.ANSWER -> (answer as? CardAnswer.Permission)?.content?.decision != PermissionDecision.Deny
            Move.LAND, Move.REPLY -> true
            Move.OPEN, Move.REVIEW -> false
        }
}

/**
 * What a notification offers once what it is about has been read: its buttons, or that it is settled already (an ask
 * answered elsewhere before the message arrived), the card when its work is ready to land, which it is reworded for, and
 * what it says opened out where that is more than its line: a permission's whole command, a plan's steps, the choices no
 * button had room for. `turn` is the card of a turn that ended, whose conversation it is then named after. `words` are the
 * sandbox's own for what it says of either.
 */
data class Offer(
    val acts: List<Act>,
    val settled: Boolean = false,
    val ready: BoardCard? = null,
    val whole: String? = null,
    val turn: BoardCard? = null,
    val words: Vocabulary = Vocabulary.DEVELOPER,
)

/**
 * The buttons a notification shows (the approved mock's "Answer from the shade"), from the asks its agent waits on
 * (`PendingAsks`) and its card (`NotifyCard`):
 * - a question that fits: up to two of its choices, then Reply, whose words answer as its Other; one that asks for a
 *   secret: Open;
 * - a plan: Approve, Read plan; a permission: Allow once, Deny, Open, but no Allow for a command too long to be read
 *   here ([COMMAND]);
 * - work ready to land: Land now, Review, or in a hands-off sandbox Accept, Look; work kept separate there asks for
 *   nothing, so its turn's end is news like any other;
 * - news about an agent, and what the assistant says: Open, Reply, whose words go to it as a message; anything else:
 *   Open.
 * Android shows three buttons at most, which is why a question of three choices opens instead.
 */
object Offers {
    /** A choice fits on a button at this length, and two of them beside Reply together at [BOTH]. */
    const val CHOICE = 24
    const val BOTH = 36

    /** The longest command a notification shows whole, opened out: allowing one takes having seen all of it. */
    const val COMMAND = 300
    const val COMMAND_LINES = 6

    /** Before anything is read, and when the reads fail: the one press that always works. */
    val OPEN_ONLY = Offer(listOf(open()))

    /**
     * `asks` absent: not read (or the read failed); `card` absent: not read, or the daemon lists no such live agent.
     * `canLand`: the reader may land work in this sandbox (the web's `canShip`, maintainer and up), which it calls by its
     * own `words`.
     */
    fun of(notice: Notice, asks: List<AskCard>?, card: BoardCard?, canLand: Boolean, words: Vocabulary = Vocabulary.DEVELOPER): Offer {
        val asked = notice.asked
        if (asked != null) {
            if (asks == null) return OPEN_ONLY
            val ask = asks.firstOrNull { it.card.requestId == asked }
                ?: asks.firstOrNull().takeIf { asked == notice.agent }
                // Read, and not among what waits: answered before this message came.
                ?: return Offer(emptyList(), settled = true)
            return Offer(forAsk(ask), whole = whole(ask))
        }
        // The summary opens on one of the chats it counts, if on any: a reply or a landing there would be to that one alone.
        if (notice.tag.startsWith(Notice.NEED) || notice.summary) return OPEN_ONLY
        if (card != null && canLand && !notice.assistant && !card.archived && card.status == READY && card.keptSeparate != true) {
            val land = Act(Move.LAND, Words(words.land), settled = Words(words.landed))
            return Offer(listOf(land, Act(Move.REVIEW, Words(words.review))), ready = card, words = words)
        }
        if (notice.agent != null && !notice.waiting) {
            val turn = card?.takeIf { notice.tag.startsWith(Notice.TURN) && !notice.assistant }
            return Offer(listOf(open(), Act(Move.REPLY, Words(R.string.shell_phone_notifications_reply))), turn = turn)
        }
        return OPEN_ONLY
    }

    private fun forAsk(ask: AskCard): List<Act> {
        val id = ask.card.requestId
        return when (ask.card.kind) {
            CardRowKind.Question -> {
                val question = ask.card.questions.singleOrNull() ?: return listOf(open())
                // What a Reply says is kept in the chat, and by the phone.
                if (question.secret == true) return listOf(open())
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
            CardRowKind.Permission -> listOfNotNull(
                Act(
                    Move.ANSWER,
                    Words(R.string.chat_chat_message_view_allow_once),
                    answer = CardAnswer.Permission(CardAnswerPermissionInner(id, PermissionDecision.Once)),
                    settled = Words(R.string.chat_card_status_allowed),
                ).takeIf { readable(ask.program) },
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

    // The daemon's line is cut to a lock screen's length: opened out, the ask is whole.
    private fun whole(ask: AskCard): String? =
        when (ask.card.kind) {
            CardRowKind.Question -> ask.card.questions.singleOrNull()?.takeUnless { fits(it.multiSelect, it.options) || it.options.isEmpty() }
                ?.let { question -> question.question + question.options.joinToString("") { "\n• ${shown(it)}" } }
            CardRowKind.Permission -> ask.program?.takeIf(::readable)?.let { "${ask.label}\n$it" }
            CardRowKind.Plan -> ask.body?.ifBlank { null }
            else -> null
        }

    private fun readable(command: String?): Boolean = command == null || (command.length <= COMMAND && command.lineSequence().count() <= COMMAND_LINES)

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
