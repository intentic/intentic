package dev.intentic.app.board

import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeAsksInner
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestAnswerInner
import dev.intentic.app.core.RequestPendingAsksInner

/** Where the board reads what an agent waits on and sends its answers: the core, or a preview's fixture. */
interface AskSource {
    /** Everything [agent] waits on the reader for, oldest first; null when the read failed. On the main thread. */
    fun pending(agent: String, done: (OutcomeAsksInner?) -> Unit)

    /** Sends [answer]; [done] gets the core's refusal of it, null once it took it. On the main thread. */
    fun answer(answer: CardAnswer, done: (failed: OutcomeFailedInner?) -> Unit)
}

/** The core: `PendingAsks` and `Answer` in the open sandbox. */
object CoreAsks : AskSource {
    override fun pending(agent: String, done: (OutcomeAsksInner?) -> Unit) =
        Calls.send(Request.PendingAsks(RequestPendingAsksInner(agent = agent))) { outcome -> done((outcome as? Outcome.Asks)?.content) }

    override fun answer(answer: CardAnswer, done: (failed: OutcomeFailedInner?) -> Unit) =
        Calls.send(Request.Answer(RequestAnswerInner(answer))) { outcome -> done((outcome as? Outcome.Failed)?.content) }
}

/** The board's answers' way out: the core, unless a preview build put its fixture here before the board was made. */
object BoardAsks {
    @Volatile
    var source: AskSource = CoreAsks
}

/**
 * The asks read for the cards waiting on the board, by agent, each kept while the card's ask is the one it was read
 * for. Read ahead (after the board's first frame, and the sheet's neighbours while it shows one), so the answer sheet
 * opens on a card whose read is already in.
 */
class AskReads(private val source: () -> AskSource, private val changed: (String) -> Unit) {
    private class Read(val key: String, val asks: List<AskCard>)

    private val reads = HashMap<String, Read>()
    private val waiting = HashMap<String, MutableList<(List<AskCard>?) -> Unit>>()

    /** Whether answers in this sandbox may be the values of secrets, as every read of it says; null before the first. */
    var secrets: Boolean? = null
        private set

    /** The asks read for [card], while still its own; null before a read came back for its current ask. */
    fun of(card: BoardCard): List<AskCard>? = reads[card.id]?.takeIf { it.key == keyOf(card) }?.asks

    /** What a read of [card] said in a line: its first ask's words, for a card whose own ask the board does not hold. */
    fun words(card: BoardCard): String? = of(card)?.firstOrNull()?.label?.takeIf(String::isNotBlank)

    /** Reads [card]'s asks unless they are in or on their way; [done] gets them (null when the read failed). */
    fun want(card: BoardCard, done: ((List<AskCard>?) -> Unit)? = null) {
        of(card)?.let { asks ->
            done?.invoke(asks)
            return
        }
        val key = keyOf(card)
        val queue = waiting[card.id]
        if (queue != null) {
            done?.let(queue::add)
            return
        }
        waiting[card.id] = listOfNotNull(done).toMutableList()
        source().pending(card.id) { read ->
            val after = waiting.remove(card.id).orEmpty()
            if (read != null) {
                reads[card.id] = Read(key, read.asks)
                secrets = read.secrets
                changed(card.id)
            }
            after.forEach { it(read?.asks) }
        }
    }

    /** Forgets every read: another sandbox is open. */
    fun forget() {
        reads.clear()
        secrets = null
    }

    /** Drops the read [request] came from once it is answered, so the next showing reads what is left. */
    fun answered(agent: String, request: String) {
        val read = reads[agent] ?: return
        val left = read.asks.filter { it.card.requestId != request }
        reads[agent] = Read(read.key, left)
    }

    private companion object {
        // A read stands for the card's ask as it was read: its request when the board names one, else its standing and
        // the moment it last moved.
        fun keyOf(card: BoardCard): String = card.ask?.requestId ?: "${card.standing}:${card.updatedAt}"
    }
}
