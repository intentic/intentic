package dev.intentic.app.board

import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SandboxWaiting

/** One row of the board's list: a lane's heading, a card with its tray, or the archive's heading while it is open. */
sealed interface BoardRow {
    /**
     * [archive]: how many cards the archive holds, for the Finished heading's door (null where the heading has none);
     * [clearable]: how many of the lane's cards its Clear would file away.
     */
    data class Lane(val lane: BoardLane, val count: Int, val archive: Int? = null, val clearable: Int = 0) : BoardRow

    /**
     * [evidence]: what the filter found said in its chat, quoted under its title (`CardEvidence.vue`); [ask]: the
     * answer it carries while it waits on the reader (redesign area 5), worked out by the board, not per bind.
     */
    data class Card(val card: BoardCard, val tray: Tray? = null, val evidence: String? = null, val ask: AskForm? = null) : BoardRow

    data class Archive(val count: Int) : BoardRow

    /**
     * What waits in the reader's other sandboxes, at the head of the Attention lane (redesign area 3): [count] over
     * [sandboxes] of them, [name] the one when it is only one.
     */
    data class Elsewhere(val count: Int, val name: String?, val sandboxes: Int) : BoardRow
}

/**
 * The agents a card started, riding under it (the web's ChildRows): the ones asking the reader always shown, the rest
 * once the tray is [open], their finished ones folded behind one more press. [working] of [total] are at work.
 */
data class Tray(
    val asks: List<BoardCard>,
    val rest: List<BoardCard>,
    val finished: List<BoardCard>,
    val open: Boolean,
    val finishedOpen: Boolean,
    val working: Int,
) {
    val total: Int get() = asks.size + rest.size + finished.size
}

/**
 * What narrows the board: the header's filter (`useAgentFilter.ts`) and its Everyone/Mine choice (`boardScope.ts`).
 * [mine] is the signed-in address while Mine is chosen. [hits] are the cards the daemon found the query said in their
 * chats, with what it quotes.
 */
data class BoardFilter(
    val query: String = "",
    val matchCase: Boolean = false,
    val mine: String? = null,
    val hits: Map<String, String?> = emptyMap(),
) {
    /** Runs of spaces read as one, the ends kept: " ui " asks for the word (`searchTermOf`). */
    val term: String get() = query.replace(WHITESPACE, " ")

    /** Two characters besides spaces at least, the daemon's own floor. */
    val searching: Boolean get() = term.trim().length >= MIN_SEARCH

    /** The card's own match: its id or branch or session named, its title, what the daemon found said, its model. */
    fun matches(card: BoardCard): Boolean {
        if (!searching) return true
        if (idMatches(card)) return true
        val folded = if (matchCase) term else term.lowercase()
        fun has(text: String?) = text != null && " ${if (matchCase) text else text.lowercase()} ".contains(folded)
        return has(card.title) || card.id in hits || has(card.model)
    }

    // A one-token query is read as a handle too (`idMatch.ts`): an id, branch or session id named whole, or a piece of
    // an id joined by `-` or `_`. Case never counts here: an id is the same id however it was pasted.
    private fun idMatches(card: BoardCard): Boolean {
        val whole = query.trim().lowercase()
        if (whole.isEmpty() || whole.any(Char::isWhitespace)) return false
        val tail = whole.split('?', '#').first().trimEnd('/').substringAfterLast('/')
        val id = card.id.lowercase()
        return tail == id ||
            whole == card.branch?.lowercase() ||
            whole == card.sessionId?.lowercase() ||
            (tail.length >= MIN_PIECE && (tail.contains('-') || tail.contains('_')) && id.contains(tail))
    }

    fun evidence(card: BoardCard): String? = if (searching) hits[card.id] else null

    fun owned(card: BoardCard): Boolean = mine == null || card.owner.equals(mine, ignoreCase = true)

    private companion object {
        val WHITESPACE = Regex("\\s+")
        const val MIN_SEARCH = 2
        const val MIN_PIECE = 3
    }
}

/** Which trays the reader opened, and whose finished riders they unfolded, by host card id. */
data class TrayState(val open: Set<String> = emptySet(), val finished: Set<String> = emptySet())

// The web board's order (boardLanes.ts): what needs the person, then what is running, then what is done.
private val LANES = listOf(BoardLane.Attention, BoardLane.Active, BoardLane.Finished)

/** How many cards the board shows after [filter], hosts and riders alike: the header's match count. */
fun matchCount(cards: List<BoardCard>, filter: BoardFilter): Int = cards.count { filter.owned(it) && filter.matches(it) }

/**
 * The board as the list draws it: each lane that has a card, under its heading, its cards in the core's order (newest
 * activity first), each with the agents it started in its tray. A rider whose host the scope or filter left off stands
 * on its own. The Finished heading stays while the archive holds anything, for its door, unless a filter is on.
 * [elsewhere], what waits in other sandboxes, heads the Attention lane, or the board when that lane is empty; a filter
 * leaves it off, as it narrows this sandbox alone.
 */
fun boardRows(
    cards: List<BoardCard>,
    filter: BoardFilter = BoardFilter(),
    trays: TrayState = TrayState(),
    archive: Int? = null,
    elsewhere: BoardRow.Elsewhere? = null,
): List<BoardRow> {
    val rows = laneRows(cards, filter, trays, archive)
    if (elsewhere == null || filter.searching) return rows
    val attention = rows.firstOrNull() as? BoardRow.Lane
    return if (attention?.lane == BoardLane.Attention) {
        listOf(attention, elsewhere) + rows.drop(1)
    } else {
        listOf(elsewhere) + rows
    }
}

/** What needs the reader in sandboxes other than [open], from the core's watch of them; null when nothing does. */
fun elsewhereOf(waiting: List<SandboxWaiting>, sandboxes: List<SandboxRow>, open: String?): BoardRow.Elsewhere? {
    val asking = waiting.filter { it.sandbox != open && (it.needsYou ?: 0u) > 0u }
    if (asking.isEmpty()) return null
    val count = asking.sumOf { it.needsYou!!.toInt() }
    val name = if (asking.size == 1) sandboxes.firstOrNull { it.id == asking[0].sandbox }?.name else null
    return BoardRow.Elsewhere(count, name, asking.size)
}

private fun laneRows(cards: List<BoardCard>, filter: BoardFilter, trays: TrayState, archive: Int?): List<BoardRow> {
    val scoped = cards.filter(filter::owned)
    val byId = scoped.associateBy { it.id }
    val riders = scoped.filter { it.host != null && it.host in byId }.groupBy { it.host!! }
    val matched = scoped.filter(filter::matches).mapTo(HashSet()) { it.id }
    val top = scoped.filter { (it.host == null || it.host !in byId) && (it.id in matched || riders[it.id].orEmpty().any { rider -> rider.id in matched }) }
    return LANES.flatMap { lane ->
        val inLane = top.filter { it.lane == lane }
        val door = if (lane == BoardLane.Finished && !filter.searching) archive?.takeIf { it > 0 } else null
        if (inLane.isEmpty() && door == null) return@flatMap emptyList()
        val clearable = if (lane == BoardLane.Finished && !filter.searching) inLane.count { it.clearable } else 0
        listOf(BoardRow.Lane(lane, inLane.size, door, clearable)) +
            inLane.map { card ->
                val own = riders[card.id].orEmpty().filter { !filter.searching || it.id in matched }
                BoardRow.Card(card, trayOf(card, own, trays, filter.searching), filter.evidence(card))
            }
    }
}

/** The archive, open in the board's place: its heading, then its cards as the board draws them. */
fun archiveRows(cards: List<BoardCard>, filter: BoardFilter = BoardFilter(), trays: TrayState = TrayState()): List<BoardRow> {
    val byId = cards.associateBy { it.id }
    val riders = cards.filter { it.host != null && it.host in byId }.groupBy { it.host!! }
    val shown = cards.filter { (it.host == null || it.host !in byId) && filter.owned(it) && filter.matches(it) }
    return listOf(BoardRow.Archive(shown.size)) + shown.map { BoardRow.Card(it, trayOf(it, riders[it.id].orEmpty(), trays, filter.searching), filter.evidence(it)) }
}

// Asks first, then work at hand (running before resting), then the finished, folded (`trayOf` in childFold.ts).
private fun trayOf(host: BoardCard, riders: List<BoardCard>, trays: TrayState, searching: Boolean): Tray? {
    if (riders.isEmpty()) return null
    val (asks, others) = riders.partition { it.calls }
    val (finished, rest) = others.partition { it.lane == BoardLane.Finished }
    return Tray(
        asks = asks,
        rest = rest.sortedByDescending { it.working },
        finished = finished,
        open = searching || host.id in trays.open,
        finishedOpen = searching || host.id in trays.finished,
        working = riders.count { it.working },
    )
}
