package dev.intentic.app.board

import dev.intentic.app.core.AgentHit
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardGroup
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
     * drawn again when the mode is switched. [faces]: what the page says of it and of the agents in its tray, by agent;
     * [again]: the card right above says it runs on the same, so its own facts are left out; [waiting]: the presses of its
     * face on their way, null for the card's own, else the line's id; [found]: it is one of a filter's results, whose title is
     * drawn whole.
     */
    data class Card(
        val card: BoardCard,
        val tray: Tray? = null,
        val evidence: Evidence? = null,
        val ask: AskForm? = null,
        val settled: Boolean = false,
        val unsent: String? = null,
        val words: Vocabulary = Vocabulary.DEVELOPER,
        val faces: Map<String, PageFace> = emptyMap(),
        val again: Boolean = false,
        val waiting: Set<String?> = emptySet(),
        val found: Boolean = false,
    ) : BoardRow {
        /** The name it goes by: its stack's, where it is an automation's or an extension's run, else its title. */
        val name: String? get() = faces[card.id]?.title ?: card.title?.takeIf(String::isNotBlank)
    }

    /**
     * A lane's foot: how many of its cards are folded under it, [fresh] of them not read yet, and whether the reader has
     * [opened] some already, which it puts away again.
     */
    data class More(val lane: BoardLane, val folded: Int, val fresh: Int, val opened: Boolean) : BoardRow

    /**
     * A card the web's board draws beside the agents ([PageCard]): [lines] of what it lists are on show and [more] are not,
     * [folded] of those told and the rest on its own page; [opened] once a press brought some. [waiting] holds what a press is
     * on its way for: null the card's own, else the line's id.
     */
    data class Paged(
        val card: PageCard,
        val lines: List<PageRow> = card.rows,
        val folded: Int = 0,
        val opened: Boolean = false,
        val waiting: Set<String?> = emptySet(),
    ) : BoardRow {
        val more: Int get() = folded + card.beyond
    }

    /** The foot of a pile of those cards: [folded] of them behind it, or none once it was [opened]. */
    data class Pile(val pile: String, val folded: Int) : BoardRow {
        val opened: Boolean get() = folded == 0
    }

    /** The heading of what stands under a lane's own order, which it folds (`LaneGroupBlock.vue`): [count] cards in it. */
    data class Group(val group: CardGroup, val count: Int, val folded: Boolean) : BoardRow

    /**
     * [open]: the archive itself, which its heading shuts; else the cards a filter found in it, under the board's. [purges]:
     * the reader may delete all of it for good.
     */
    data class Archive(val count: Int, val open: Boolean = true, val purges: Boolean = false) : BoardRow

    /**
     * What waits in the reader's other sandboxes, at the head of the Attention lane (redesign area 3): [count] over
     * [sandboxes] of them, [name] and [sandbox] the one when it is only one.
     */
    data class Elsewhere(val count: Int, val name: String?, val sandboxes: Int, val sandbox: String? = null) : BoardRow

    /** What the sandbox's accounts have left, over everything else. */
    data class Usage(val gauges: List<Gauge>) : BoardRow

    /** The heading over the messages kept for new agents and not sent, [count] of them, which it folds. */
    data class Drafts(val count: Int, val folded: Boolean = false) : BoardRow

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

/**
 * What the page told of the board ([PageBoard]) and what the reader opened of it: a card's lines past the few at rest, by
 * how many presses, and the piles. [faces] are what it says of the agents, and [waits] whether a card's press, or a line's,
 * is on its way.
 */
class Beside(
    val cards: List<PageCard> = emptyList(),
    val faces: Map<String, PageFace> = emptyMap(),
    val lines: Map<String, Int> = emptyMap(),
    val piles: Set<String> = emptySet(),
    val waits: (card: String, row: String?) -> Boolean = { _, _ -> false },
)

/**
 * What the filter found, and where in it the words stand: said in the chat by the person ([byUser]) or the agent, with [more]
 * of its messages that hold them too, or what the card runs on (null [byUser]).
 */
data class Evidence(val text: String, val marks: List<IntRange>, val byUser: Boolean? = null, val more: Int = 0)

/**
 * The agents a card started, riding under it (the web's ChildRows): the ones asking the reader always shown, the rest
 * once the tray is [open] by a press on the count in the card's ring, the finished ones folded behind one more press
 * while others stand over them. [working] of [total] are at work. [beside] is what the page says stands there without being
 * an agent with a card: a workflow run, an agent yet to start, one the card's own runtime runs.
 */
data class Tray(
    val asks: List<BoardCard>,
    val rest: List<BoardCard>,
    val finished: List<BoardCard>,
    val open: Boolean,
    val finishedOpen: Boolean,
    val working: Int,
    val beside: List<PageRow> = emptyList(),
) {
    val total: Int get() = asks.size + rest.size + finished.size + beside.size

    /** Whether opening it shows anything more than the asks already on show. */
    val opens: Boolean get() = rest.isNotEmpty() || finished.isNotEmpty() || beside.isNotEmpty()
}

/**
 * What narrows the board: the header's filter (`useAgentFilter.ts`), its capitals counting when [matchCase], and whose
 * cards it shows (`boardScope.ts`), by [owner]'s address, null for everybody's. [hits] are the cards the daemon found the
 * query said in their chats, with what it quotes.
 */
data class BoardFilter(
    val query: String = "",
    val owner: String? = null,
    val matchCase: Boolean = false,
    val hits: Map<String, AgentHit> = emptyMap(),
) {
    /** What the daemon is asked for: runs of spaces read as one, none at the ends ([SearchWords]). */
    val term: String get() = query.trim().replace(WHITESPACE, " ")

    /** Two characters besides spaces at least, the daemon's own floor. */
    val searching: Boolean get() = term.length >= MIN_SEARCH

    private val words by lazy(LazyThreadSafetyMode.NONE) { SearchWords(query, matchCase) }

    /**
     * The card's own match: its id or branch or session named, its title or the name it goes by, what the daemon found said, its
     * model, by its id or by the name [face] says it under, or the words the reader has written to it and not sent.
     */
    fun matches(card: BoardCard, face: PageFace? = null, unsent: String? = null): Boolean {
        if (!searching) return true
        return card.id in hits || idMatches(card) || listOfNotNull(card.title, face?.title, card.model, face?.facts, face?.rides?.says, unsent).any(words::found)
    }

    /** How near a match is, the nearest first: an id named whole, then its title, then anything else of it (`leadWith`). */
    fun rank(card: BoardCard, face: PageFace? = null): Int = when {
        !searching -> 0
        idMatches(card) -> 0
        listOfNotNull(card.title, face?.title).any(words::found) -> 1
        else -> 2
    }

    /** True when the query names this card whole (its id, branch or session id), ignoring case. */
    fun exact(card: BoardCard): Boolean {
        if (!searching) return false
        val whole = query.trim().lowercase()
        if (whole.isEmpty() || whole.any(Char::isWhitespace)) return false
        val tail = whole.split('?', '#').first().trimEnd('/').substringAfterLast('/')
        return tail == card.id.lowercase() ||
            whole == card.branch?.lowercase() ||
            whole == card.sessionId?.lowercase()
    }

    // A one-token query is read as a handle too (`idMatch.ts`): an id, branch or session id named whole, or a piece of
    // an id joined by `-` or `_`. Case never counts here: an id is the same id however it was pasted.
    private fun idMatches(card: BoardCard): Boolean {
        if (exact(card)) return true
        val whole = query.trim().lowercase()
        if (whole.isEmpty() || whole.any(Char::isWhitespace)) return false
        val tail = whole.split('?', '#').first().trimEnd('/').substringAfterLast('/')
        return tail.length >= MIN_PIECE && (tail.contains('-') || tail.contains('_')) && card.id.lowercase().contains(tail)
    }

    /** Whether a draft's words hold the query: it has no title, model or chat to be found by. */
    fun matches(draft: DraftCard): Boolean = !searching || words.found(draft.said())

    /**
     * What of a card that is no agent's holds the query: all of it where its own words do, else the lines that do. Null for
     * none.
     */
    fun found(card: PageCard): PageCard? {
        if (!searching || listOfNotNull(card.title, card.says, card.note).any(words::found)) return card
        val lines = card.rows.filter { row -> listOfNotNull(row.title, row.says, row.note).any(words::found) }
        return if (lines.isEmpty()) null else card.copy(rows = lines, beyond = 0)
    }

    /** What says why a card was found: what its chat said, else what it runs on where only that holds the query. */
    fun evidence(card: BoardCard, face: PageFace? = null): Evidence? {
        if (!searching) return null
        val hit = hits[card.id]
        hit?.snippet?.let { return Evidence(it, words.marks(it), hit.by_user, hit.more?.toInt() ?: 0) }
        val runsOn = listOfNotNull(face?.facts, card.model).takeIf { rank(card, face) == 2 }?.firstOrNull(words::found)
        return runsOn?.let { Evidence(it, words.marks(it)) }
    }

    fun owned(card: BoardCard): Boolean = owner == null || card.owner.equals(owner, ignoreCase = true)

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

/** How many more each press on the foot draws, a lane's and a card's alike. */
const val LANE_PAGE = 20

// Folding one or two cards would put a line nearly as tall in their place.
private const val LEAST_FOLDED = 3

// The web board's order (boardLanes.ts): what needs the person, then what is running, then what is done.
private val LANES = listOf(BoardLane.Attention, BoardLane.Active, BoardLane.Finished)

/**
 * How many cards and [drafts] [filter] keeps on the board (each host once, its matching riders collapsed inside its tray),
 * and of the page's cards [beside] them, by the line where a line is what was found: the header's match count.
 */
fun matchCount(
    cards: List<BoardCard>,
    filter: BoardFilter,
    drafts: List<DraftCard> = emptyList(),
    beside: Beside = Beside(),
    unsent: Map<String, String> = emptyMap(),
): Int =
    cardRows(cards, filter, TrayState(), beside, unsent).size + drafts.count(filter::matches) +
        beside.cards.sumOf { card -> filter.found(card)?.let { found -> if (found === card) 1 else found.rows.size } ?: 0 }

/**
 * The board as the list draws it: each lane that has a card, under its heading, its cards in the core's order (newest
 * activity first), each with the agents it started in its tray. A rider whose host the scope or filter left off stands
 * on its own. The Finished heading stays while the archive holds anything, for its door, unless a filter is on.
 * [elsewhere], what waits in other sandboxes, heads the Attention lane, or the board when that lane is empty; a filter
 * leaves it off, as it narrows this sandbox alone. [drafts], the reader's own messages waiting to be sent, follow what
 * needs them, before what runs without them; [usage] stands over it all, and a filter leaves it off too.
 *
 * A lane past [LANE_WINDOW] cards folds the rest under its foot, [LANE_PAGE] of them back for each of its [pages]; what
 * may not go out of sight there is [holdsPlace]'s, [unsent] the words the reader has written to an agent and not sent. What goes by itself
 * stands under Active, and what recurs under Finished, each under a heading that folds it ([folds]), as the drafts' does
 * ([draftsShut]). A filter folds nothing: every match is on show.
 *
 * [beside] is what the web's board draws beside the agents, each card where the page says it stands.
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
    unsent: Map<String, String> = emptyMap(),
    beside: Beside = Beside(),
    folds: Set<CardGroup> = emptySet(),
    draftsShut: Boolean = false,
): List<BoardRow> {
    val shown = cardRows(cards, filter, trays, beside, unsent)
    val lanes = LANES.associateWith { lane -> laneRows(lane, shown, filter, archive, pages, unsent, beside, folds) }
    val attention = lanes.getValue(BoardLane.Attention)
    val waits = elsewhere.takeUnless { filter.searching }
    val written = drafts.filter(filter::matches)
    return buildList {
        if (usage.isNotEmpty() && !filter.searching) add(BoardRow.Usage(usage))
        addAll(attention.take(1))
        waits?.let(::add)
        addAll(attention.drop(1))
        val shut = draftsShut && !filter.searching
        if (written.isNotEmpty()) add(BoardRow.Drafts(written.size, shut))
        if (!shut) written.mapTo(this, BoardRow::Draft)
        for (lane in LANES) if (lane != BoardLane.Attention) addAll(lanes.getValue(lane))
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

/**
 * What the Finished heading's Clear files away: every finished card that may go, the folded ones with the rest, each with
 * those of its tray that may go too ([familyOf]).
 */
fun clearableIds(cards: List<BoardCard>, filter: BoardFilter): List<String> =
    cardRows(cards, filter, TrayState()).filter { it.card.lane == BoardLane.Finished && it.card.clearable }
        .flatMap { row -> listOf(row.card.id) + familyOf(row.card, cards) }

/**
 * What is filed away or comes back with a card: the agents in its tray that have settled, or in the archive every one of
 * them (the web's `familyOf`). One at work, or with a message booked in it, is never taken, and stands on its own card once
 * the one over it has left.
 */
fun familyOf(card: BoardCard, cards: List<BoardCard>): List<String> =
    cards.filter { it.host == card.id && (card.archived || it.clearable) }.map { it.id }

// A lane: its heading, the page's cards over its agents, the agents in their order, the page's under them, and last its group
// under a heading of its own. Nothing at all where it holds nothing.
private fun laneRows(
    lane: BoardLane,
    shown: List<BoardRow.Card>,
    filter: BoardFilter,
    archive: Int?,
    pages: Map<BoardLane, Int>,
    unsent: Map<String, String>,
    beside: Beside,
    folds: Set<CardGroup>,
): List<BoardRow> {
    val inLane = shown.filter { it.card.lane == lane }.let { rows ->
        if (filter.searching) {
            rows.sortedBy { row ->
                val exactChild = row.tray?.let { it.asks + it.rest + it.finished }?.any(filter::exact) == true
                if (exactChild) 0 else filter.rank(row.card, beside.faces[row.card.id])
            }
        } else {
            rows
        }
    }
    val paged = beside.cards.filter { it.on == lane }.mapNotNull(filter::found)
    val door = if (lane == BoardLane.Finished && !filter.searching) archive?.takeIf { it > 0 } else null
    if (inLane.isEmpty() && paged.isEmpty() && door == null) return emptyList()
    val clearable = if (lane == BoardLane.Finished && !filter.searching) inLane.count { it.card.clearable } else 0
    // Matches are one run, whatever group they would stand in.
    val group = groupOf(lane).takeUnless { filter.searching }
    val (grouped, own) = inLane.partition { group != null && it.card.group == group }
    val next = paged.filter { it.at == PageCard.NEXT }
    return buildList {
        add(BoardRow.Lane(lane, inLane.size, door, clearable))
        addAll(pagedRows(paged.filter { it.at != PageCard.UNDER && it.at != PageCard.NEXT }, beside, filter.searching))
        addAll(saidOnce(if (filter.searching) own else folded(lane, own, pages[lane] ?: 0, unsent.keys)))
        addAll(pagedRows(paged.filter { it.at == PageCard.UNDER }, beside, filter.searching))
        if (group == null || grouped.isEmpty() && next.isEmpty()) {
            addAll(pagedRows(next, beside, filter.searching))
        } else {
            add(BoardRow.Group(group, grouped.size + next.size, group in folds))
            if (group !in folds) {
                addAll(pagedRows(next, beside, searching = false))
                addAll(saidOnce(if (group == CardGroup.Routines) grouped.sortedWith(BY_NAME) else grouped))
            }
        }
    }
}

// A list to look one up in, so by name, and the same on every visit.
private val BY_NAME = compareBy<BoardRow.Card, String>(String.CASE_INSENSITIVE_ORDER) { it.name.orEmpty() }.thenBy { it.card.id }

// What a card runs on is left out where the card right above it says the same (`repeatedSetup.ts`): a run of them says it
// once. Agents' rows under a card say their own, so the next card says it again.
private fun saidOnce(rows: List<BoardRow>): List<BoardRow> {
    var above: String? = null
    return rows.map { row ->
        val facts = (row as? BoardRow.Card)?.let { it.faces[it.card.id]?.facts }
        val again = facts != null && facts == above
        above = facts.takeIf { row is BoardRow.Card && (row.tray == null || !row.tray.open && row.tray.asks.isEmpty()) }
        if (again) row.copy(again = true) else row
    }
}

// What each lane sets apart from its own order (`laneGroups.ts`).
private fun groupOf(lane: BoardLane): CardGroup? = when (lane) {
    BoardLane.Attention -> null
    BoardLane.Active -> CardGroup.Next
    BoardLane.Finished -> CardGroup.Routines
}

// The page's cards as they are drawn: a pile's behind its foot, at the place of its first, and each card's lines down to the
// few it keeps at rest.
private fun pagedRows(cards: List<PageCard>, beside: Beside, searching: Boolean): List<BoardRow> {
    val piles = cards.filter { it.pile != null && !searching }.groupBy { it.pile!! }
    return cards.flatMap { card ->
        val pile = card.pile?.takeUnless { searching }
        val foot = if (pile != null && piles.getValue(pile).last() === card) listOf(BoardRow.Pile(pile, if (pile in beside.piles) 0 else piles.getValue(pile).size)) else emptyList()
        val drawn = if (pile != null && pile !in beside.piles) emptyList() else listOf(paged(card, beside, searching))
        drawn + foot
    }
}

private fun paged(card: PageCard, beside: Beside, searching: Boolean): BoardRow.Paged {
    val pressed = beside.lines[card.id] ?: 0
    val room = if (searching) card.rows.size else (card.rest ?: card.rows.size) + pressed * LANE_PAGE
    val waiting = (listOf(null) + card.rows.map(PageRow::id)).filterTo(HashSet()) { beside.waits(card.id, it) }
    return BoardRow.Paged(card, card.rows.take(room), (card.rows.size - room).coerceAtLeast(0), pressed > 0 && !searching, waiting)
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
private fun cardRows(
    cards: List<BoardCard>,
    filter: BoardFilter,
    trays: TrayState,
    beside: Beside = Beside(),
    unsent: Map<String, String> = emptyMap(),
): List<BoardRow.Card> {
    val scoped = cards.filter(filter::owned)
    val byId = scoped.associateBy { it.id }
    val riders = scoped.filter { it.host != null && it.host in byId }.groupBy { it.host!! }
    val matched = scoped.filter { filter.matches(it, beside.faces[it.id], unsent[it.id]) }.mapTo(HashSet()) { it.id }
    return scoped.mapNotNull { card ->
        if (card.host != null && card.host in byId) return@mapNotNull null
        val own = riders[card.id].orEmpty()
        if (card.id !in matched && own.none { it.id in matched }) return@mapNotNull null
        val shown = if (filter.searching) own.filter { it.id in matched } else own
        val face = beside.faces[card.id]
        BoardRow.Card(
            card,
            trayOf(card, shown, trays, filter.searching, beside.faces, filter),
            filter.evidence(card, face),
            faces = (shown + card).mapNotNull { beside.faces[it.id] }.associateBy(PageFace::agent),
            waiting = if (face == null) emptySet() else (listOf(null) + (face.rows + face.tray).map(PageRow::id)).filterTo(HashSet()) { beside.waits(face.card, it) },
            found = filter.searching,
        )
    }
}

/** The archive, open in the board's place: its heading, whose Delete all [purges] offers, then its cards as the board draws them. */
fun archiveRows(cards: List<BoardCard>, filter: BoardFilter = BoardFilter(), trays: TrayState = TrayState(), purges: Boolean = false): List<BoardRow> {
    val rows = cardRows(cards, filter, trays)
    return listOf(BoardRow.Archive(rows.size, purges = purges && cards.isNotEmpty() && !filter.searching)) + rows
}

/** What a filter finds in the archive, under the board's own: its heading and cards, or nothing. */
fun archiveHits(cards: List<BoardCard>, filter: BoardFilter, trays: TrayState = TrayState()): List<BoardRow> {
    if (!filter.searching) return emptyList()
    val found = cardRows(cards, filter, trays)
    return if (found.isEmpty()) emptyList() else listOf(BoardRow.Archive(found.size, open = false)) + found
}

/** The earlier chats a search found that no card stands for, last of what it found: a card as the page's others are. */
fun earlierRows(found: PageCard?, filter: BoardFilter, beside: Beside): List<BoardRow> =
    if (found == null || !filter.searching) emptyList() else listOf(paged(found, beside, searching = false))

// Asks first, then work at hand (running before resting), then the finished, folded (`trayOf` in childFold.ts).
// While searching, trays stay shut until the host is opened (or a rider is named whole by its id), and asking riders ride
// inside `rest` so no child rows leak outside a shut tray.
private fun trayOf(
    host: BoardCard,
    riders: List<BoardCard>,
    trays: TrayState,
    searching: Boolean,
    faces: Map<String, PageFace>,
    filter: BoardFilter = BoardFilter(),
): Tray? {
    // A filter's results are agents: what stands beside them in a tray is none.
    val beside = if (searching) emptyList() else faces[host.id]?.tray.orEmpty()
    if (riders.isEmpty() && beside.isEmpty()) return null
    val (asks, others) = riders.partition { it.calls }
    // One whose ending the reader has not opened is not over yet, whatever the fold says.
    val (finished, rest) = others.partition { it.lane == BoardLane.Finished && (searching || faces[it.id]?.rides?.news != true) }
    val exactChild = searching && riders.any(filter::exact)
    val exactFinished = searching && finished.any(filter::exact)
    return Tray(
        asks = if (searching) emptyList() else asks,
        rest = (if (searching) asks else emptyList()) + rest.sortedByDescending { it.working },
        finished = finished,
        open = exactChild || host.id in trays.open,
        finishedOpen = exactFinished || host.id in trays.finished,
        working = riders.count { it.working } + beside.size,
        beside = beside,
    )
}
