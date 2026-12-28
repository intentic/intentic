package dev.intentic.app.board

import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.DraftCard
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SandboxWaiting
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.usage.Gauge

/** One row of the board's list: a lane's heading, a card with its tray, or the archive's heading while it is open. */
sealed interface BoardRow {
    /**
     * [archive]: how many cards the archive holds, for the Finished heading's door (null where the heading has none);
     * [clearable]: how many of the lane's cards its Clear would file away.
     */
    data class Lane(val lane: BoardLane, val count: Int, val archive: Int? = null, val clearable: Int = 0) : BoardRow

    /**
     * [evidence]: what the filter found said in its chat, quoted under its title (`CardEvidence.vue`); [ask]: the
     * answer it carries while it waits on the reader (redesign area 5), worked out by the board, not per bind;
     * [settled]: the reader's press here has dealt with what it waited on, before the core says so; [unsent]: words
     * written to it and not sent; [words]: those of the sandbox it is in, on the row so that a card drawn in one mode's is
     * drawn again when the mode is switched.
     */
    data class Card(
        val card: BoardCard,
        val tray: Tray? = null,
        val evidence: Evidence? = null,
        val ask: AskForm? = null,
        val settled: Boolean = false,
        val unsent: String? = null,
        val words: Vocabulary = Vocabulary.DEVELOPER,
    ) : BoardRow

    /**
     * A lane's foot: how many of its cards are folded under it, [fresh] of them not read yet, and whether the reader has
     * [opened] some already, which it puts away again.
     */
    data class More(val lane: BoardLane, val folded: Int, val fresh: Int, val opened: Boolean) : BoardRow

    /** [open]: the archive itself, which its heading shuts; else the cards a filter found in it, under the board's. */
    data class Archive(val count: Int, val open: Boolean = true) : BoardRow

    /**
     * What waits in the reader's other sandboxes, at the head of the Attention lane (redesign area 3): [count] over
     * [sandboxes] of them, [name] and [sandbox] the one when it is only one.
     */
    data class Elsewhere(val count: Int, val name: String?, val sandboxes: Int, val sandbox: String? = null) : BoardRow

    /** What the sandbox's accounts have left, over everything else. */
    data class Usage(val gauges: List<Gauge>) : BoardRow

    /** The heading over the messages kept for new agents and not sent, [count] of them. */
    data class Drafts(val count: Int) : BoardRow

    /** One of them, a card of its own: a press writes on, a swipe discards it. */
    data class Draft(val draft: DraftCard) : BoardRow
}

/**
 * What unsent words read as in a line or two: themselves on one line, as a message's own breaks would spend the room on
 * a greeting, or the first file's name where there are none.
 */
fun DraftCard.said(): String =
    words.text.trim().replace(BREAKS, " ").ifEmpty { words.attachments.firstOrNull()?.substringAfterLast('/').orEmpty() }

private val BREAKS = Regex("\\s+")

/** What a chat said that the filter found, and where in it the words stand. */
data class Evidence(val text: String, val marks: List<IntRange>)

/**
 * The agents a card started, riding under it (the web's ChildRows): the ones asking the reader always shown, the rest
 * once the tray is [open] by a press on the count in the card's ring, the finished ones folded behind one more press
 * while others stand over them. [working] of [total] are at work.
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

    /** Whether opening it shows anything more than the asks already on show. */
    val opens: Boolean get() = rest.isNotEmpty() || finished.isNotEmpty()
}

/**
 * What narrows the board: the header's filter (`useAgentFilter.ts`) and its Everyone/Mine choice (`boardScope.ts`).
 * [mine] is the signed-in address while Mine is chosen. [hits] are the cards the daemon found the query said in their
 * chats, with what it quotes.
 */
data class BoardFilter(
    val query: String = "",
    val mine: String? = null,
    val hits: Map<String, String?> = emptyMap(),
) {
    /** What the daemon is asked for: runs of spaces read as one, none at the ends ([SearchWords]). */
    val term: String get() = query.trim().replace(WHITESPACE, " ")

    /** Two characters besides spaces at least, the daemon's own floor. */
    val searching: Boolean get() = term.length >= MIN_SEARCH

    private val words by lazy(LazyThreadSafetyMode.NONE) { SearchWords(query) }

    /** The card's own match: its id or branch or session named, its title, what the daemon found said, its model. */
    fun matches(card: BoardCard): Boolean {
        if (!searching) return true
        return card.id in hits || idMatches(card) || card.title?.let(words::found) == true || card.model?.let(words::found) == true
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

    /** Whether a draft's words hold the query: it has no title, model or chat to be found by. */
    fun matches(draft: DraftCard): Boolean = !searching || words.found(draft.said())

    fun evidence(card: BoardCard): Evidence? = if (searching) hits[card.id]?.let { Evidence(it, words.marks(it)) } else null

    fun owned(card: BoardCard): Boolean = mine == null || card.owner.equals(mine, ignoreCase = true)

    private companion object {
        val WHITESPACE = Regex("\\s+")
        const val MIN_SEARCH = 2
        const val MIN_PIECE = 3
    }
}

/** Which trays the reader opened, and whose finished riders they unfolded, by host card id. */
data class TrayState(val open: Set<String> = emptySet(), val finished: Set<String> = emptySet())

/** How many cards a lane draws before its foot folds the rest: the web board's own cap (`FINISHED_WINDOW`), and about a phone's screen of them. */
const val LANE_WINDOW = 7

/** How many more each press on the foot draws. */
const val LANE_PAGE = 20

// Folding one or two cards would put a line nearly as tall in their place.
private const val LEAST_FOLDED = 3

// The web board's order (boardLanes.ts): what needs the person, then what is running, then what is done.
private val LANES = listOf(BoardLane.Attention, BoardLane.Active, BoardLane.Finished)

/** How many of [cards] and [drafts] [filter] keeps, hosts and riders alike: the header's match count. */
fun matchCount(cards: List<BoardCard>, filter: BoardFilter, drafts: List<DraftCard> = emptyList()): Int =
    cards.count { filter.owned(it) && filter.matches(it) } + drafts.count(filter::matches)

/**
 * The board as the list draws it: each lane that has a card, under its heading, its cards in the core's order (newest
 * activity first), each with the agents it started in its tray. A rider whose host the scope or filter left off stands
 * on its own. The Finished heading stays while the archive holds anything, for its door, unless a filter is on.
 * [elsewhere], what waits in other sandboxes, heads the Attention lane, or the board when that lane is empty; a filter
 * leaves it off, as it narrows this sandbox alone. [drafts], the reader's own messages waiting to be sent, follow what
 * needs them, before what runs without them; [usage] stands over it all, and a filter leaves it off too.
 *
 * A lane past [LANE_WINDOW] cards folds the rest under its foot, [LANE_PAGE] of them back for each of its [pages]; what
 * may not go out of sight there is [holdsPlace]'s, [unsent] naming the agents the reader has words for. A filter folds
 * nothing: every match is on show.
 */
fun boardRows(
    cards: List<BoardCard>,
    filter: BoardFilter = BoardFilter(),
    trays: TrayState = TrayState(),
    archive: Int? = null,
    elsewhere: BoardRow.Elsewhere? = null,
    drafts: List<DraftCard> = emptyList(),
    usage: List<Gauge> = emptyList(),
    pages: Map<BoardLane, Int> = emptyMap(),
    unsent: Set<String> = emptySet(),
): List<BoardRow> {
    val rows = laneRows(cards, filter, trays, archive, pages, unsent)
    val attention = rows.takeIf { (it.firstOrNull() as? BoardRow.Lane)?.lane == BoardLane.Attention }
        ?.let { all -> all.take(1 + all.drop(1).takeWhile { it is BoardRow.Card }.size) }.orEmpty()
    val waits = elsewhere.takeUnless { filter.searching }
    val written = drafts.filter(filter::matches)
    return buildList {
        if (usage.isNotEmpty() && !filter.searching) add(BoardRow.Usage(usage))
        addAll(attention.take(1))
        waits?.let(::add)
        addAll(attention.drop(1))
        if (written.isNotEmpty()) add(BoardRow.Drafts(written.size))
        written.mapTo(this, BoardRow::Draft)
        addAll(rows.drop(attention.size))
    }
}

/** What needs the reader in sandboxes other than [open], from the core's watch of them; null when nothing does. */
fun elsewhereOf(waiting: List<SandboxWaiting>, sandboxes: List<SandboxRow>, open: String?): BoardRow.Elsewhere? {
    val asking = waiting.filter { it.sandbox != open && (it.needsYou ?: 0u) > 0u }
    if (asking.isEmpty()) return null
    val count = asking.sumOf { it.needsYou!!.toInt() }
    val only = if (asking.size == 1) sandboxes.firstOrNull { it.id == asking[0].sandbox } else null
    return BoardRow.Elsewhere(count, only?.name, asking.size, only?.id)
}

/** What the Finished heading's Clear files away: every finished card that may go, the folded ones with the rest. */
fun clearableIds(cards: List<BoardCard>, filter: BoardFilter): List<String> =
    cardRows(cards, filter, TrayState()).filter { it.card.lane == BoardLane.Finished && it.card.clearable }.map { it.card.id }

private fun laneRows(
    cards: List<BoardCard>,
    filter: BoardFilter,
    trays: TrayState,
    archive: Int?,
    pages: Map<BoardLane, Int>,
    unsent: Set<String>,
): List<BoardRow> {
    val shown = cardRows(cards, filter, trays)
    return LANES.flatMap { lane ->
        val inLane = shown.filter { it.card.lane == lane }
        val door = if (lane == BoardLane.Finished && !filter.searching) archive?.takeIf { it > 0 } else null
        if (inLane.isEmpty() && door == null) return@flatMap emptyList()
        val clearable = if (lane == BoardLane.Finished && !filter.searching) inLane.count { it.card.clearable } else 0
        val drawn = if (filter.searching) inLane else folded(lane, inLane, pages[lane] ?: 0, unsent)
        listOf(BoardRow.Lane(lane, inLane.size, door, clearable)) + drawn
    }
}

// The lane's cards in their own order down to its window, then its foot.
private fun folded(lane: BoardLane, cards: List<BoardRow.Card>, pages: Int, unsent: Set<String>): List<BoardRow> {
    if (cards.size < LANE_WINDOW + LEAST_FOLDED) return cards
    val (held, others) = cards.partition { holdsPlace(lane, it.card, unsent) }
    val room = (LANE_WINDOW - held.size).coerceAtLeast(0) + pages * LANE_PAGE
    if (others.size < room + LEAST_FOLDED) return if (pages == 0) cards else cards + BoardRow.More(lane, folded = 0, fresh = 0, opened = true)
    val away = others.drop(room)
    val gone = away.mapTo(HashSet()) { it.card.id }
    return cards.filter { it.card.id !in gone } + BoardRow.More(lane, away.size, away.count { it.card.unread }, opened = pages > 0)
}

// What a lane never folds: anything that needs the reader, what is at work now, and in Finished what still owes a press
// or holds the reader's own words. It takes its place in the window first.
private fun holdsPlace(lane: BoardLane, card: BoardCard, unsent: Set<String>): Boolean = when (lane) {
    BoardLane.Attention -> true
    BoardLane.Active -> card.working || card.familyGoing || card.startedHere != null
    BoardLane.Finished -> card.id in unsent || card.status == "ready" || card.status == "landing"
}

// Each card that stands on its own, the filter's own or bringing a rider that is, with its tray.
private fun cardRows(cards: List<BoardCard>, filter: BoardFilter, trays: TrayState): List<BoardRow.Card> {
    val scoped = cards.filter(filter::owned)
    val byId = scoped.associateBy { it.id }
    val riders = scoped.filter { it.host != null && it.host in byId }.groupBy { it.host!! }
    val matched = scoped.filter(filter::matches).mapTo(HashSet()) { it.id }
    return scoped.mapNotNull { card ->
        if (card.host != null && card.host in byId) return@mapNotNull null
        val own = riders[card.id].orEmpty()
        if (card.id !in matched && own.none { it.id in matched }) return@mapNotNull null
        val shown = if (filter.searching) own.filter { it.id in matched } else own
        BoardRow.Card(card, trayOf(card, shown, trays, filter.searching), filter.evidence(card))
    }
}

/** The archive, open in the board's place: its heading, then its cards as the board draws them. */
fun archiveRows(cards: List<BoardCard>, filter: BoardFilter = BoardFilter(), trays: TrayState = TrayState()): List<BoardRow> {
    val rows = cardRows(cards, filter, trays)
    return listOf(BoardRow.Archive(rows.size)) + rows
}

/** What a filter finds in the archive, under the board's own: its heading and cards, or nothing. */
fun archiveHits(cards: List<BoardCard>, filter: BoardFilter, trays: TrayState = TrayState()): List<BoardRow> {
    if (!filter.searching) return emptyList()
    val found = cardRows(cards, filter, trays)
    return if (found.isEmpty()) emptyList() else listOf(BoardRow.Archive(found.size, open = false)) + found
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
