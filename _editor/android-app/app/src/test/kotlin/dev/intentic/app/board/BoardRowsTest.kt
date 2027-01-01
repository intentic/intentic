package dev.intentic.app.board

import dev.intentic.app.boardCard
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.AgentHit
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.DraftCard
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.core.SandboxWaiting
import dev.intentic.app.sandboxRow
import dev.intentic.app.usage.Gauge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BoardRowsTest {
    private fun card(id: String, lane: BoardLane = BoardLane.Active, updatedAt: Double = 1.0) = boardCard(id, lane, updatedAt)

    private fun cardsOf(rows: List<BoardRow>) = rows.filterIsInstance<BoardRow.Card>().map { it.card.id }

    @Test
    fun lanesComeInTheWebsOrderEachUnderItsHeadingKeepingTheCoresOrder() {
        val cards = listOf(
            card("f1", BoardLane.Finished, 9.0),
            card("a1", BoardLane.Attention, 8.0),
            card("v1", BoardLane.Active, 7.0),
            card("a2", BoardLane.Attention, 6.0),
        )
        assertEquals(
            listOf(
                BoardRow.Lane(BoardLane.Attention, 2),
                BoardRow.Card(cards[1]),
                BoardRow.Card(cards[3]),
                BoardRow.Lane(BoardLane.Active, 1),
                BoardRow.Card(cards[2]),
                BoardRow.Lane(BoardLane.Finished, 1),
                BoardRow.Card(cards[0]),
            ),
            boardRows(cards),
        )
    }

    @Test
    fun anEmptyLaneHasNoHeadingButFinishedKeepsItsForTheArchivesDoor() {
        val only = card("f1", BoardLane.Finished)
        assertEquals(listOf(BoardRow.Lane(BoardLane.Finished, 1), BoardRow.Card(only)), boardRows(listOf(only)))
        assertEquals(emptyList<BoardRow>(), boardRows(emptyList()))
        assertEquals(emptyList<BoardRow>(), boardRows(emptyList(), archive = 0))
        assertEquals(listOf(BoardRow.Lane(BoardLane.Finished, 0, archive = 4)), boardRows(emptyList(), archive = 4))
        // A filter is no time for the door: the archive's hits are not drawn under it.
        assertEquals(emptyList<BoardRow>(), boardRows(emptyList(), BoardFilter(query = "checkout"), archive = 4))
    }

    @Test
    fun finishedCountsWhatItsClearWouldFileAway() {
        val done = card("f1", BoardLane.Finished).copy(clearable = true)
        val kept = card("f2", BoardLane.Finished)
        val heading = boardRows(listOf(done, kept), archive = 2).first() as BoardRow.Lane
        assertEquals(BoardRow.Lane(BoardLane.Finished, 2, archive = 2, clearable = 1), heading)
    }

    private fun finished(count: Int) = List(count) { card("f$it", BoardLane.Finished, 100.0 - it) }

    private fun foot(rows: List<BoardRow>) = rows.filterIsInstance<BoardRow.More>().singleOrNull()

    @Test
    fun aLongFinishedLaneDrawsItsWindowAndFoldsTheRestUnderItsFoot() {
        val cards = finished(30).mapIndexed { at, card -> card.copy(unread = at % 2 == 0, clearable = true) }
        val rows = boardRows(cards)
        assertEquals(cards.take(7).map { it.id }, cardsOf(rows))
        assertEquals(BoardRow.More(BoardLane.Finished, folded = 23, fresh = 11, opened = false), rows.last())
        // The heading still speaks for the whole lane, and Clear files away what is folded too.
        assertEquals(BoardRow.Lane(BoardLane.Finished, 30, clearable = 30), rows.first())
        assertEquals(cards.map { it.id }, clearableIds(cards, BoardFilter()))
    }

    @Test
    fun eachPressOnTheFootDrawsAPageMoreUntilOnlyTheWayBackIsLeft() {
        val cards = finished(30)
        val once = boardRows(cards, pages = mapOf(BoardLane.Finished to 1))
        assertEquals(27, cardsOf(once).size)
        assertEquals(BoardRow.More(BoardLane.Finished, folded = 3, fresh = 0, opened = true), foot(once))
        val twice = boardRows(cards, pages = mapOf(BoardLane.Finished to 2))
        assertEquals(30, cardsOf(twice).size)
        assertEquals(BoardRow.More(BoardLane.Finished, folded = 0, fresh = 0, opened = true), foot(twice))
        // Another lane's press is not this one's.
        assertEquals(7, cardsOf(boardRows(cards, pages = mapOf(BoardLane.Active to 1))).size)
    }

    @Test
    fun aFootIsNotDrawnForACardOrTwo() {
        assertNull(foot(boardRows(finished(9))))
        assertEquals(9, cardsOf(boardRows(finished(9))).size)
        assertEquals(3, foot(boardRows(finished(10)))!!.folded)
        // Opened, then filed away down to a lane that needs no foot.
        assertNull(foot(boardRows(finished(9), pages = mapOf(BoardLane.Finished to 1))))
    }

    @Test
    fun finishedWorkThatStillOwesSomethingKeepsItsPlaceInTheWindow() {
        val cards = finished(30).toMutableList()
        cards[20] = cards[20].copy(status = "ready")
        val rows = boardRows(cards, unsent = mapOf("f25" to "and the tests"))
        assertEquals(listOf("f0", "f1", "f2", "f3", "f4", "f20", "f25"), cardsOf(rows))
        assertEquals(23, foot(rows)!!.folded)
    }

    @Test
    fun whatNeedsTheReaderOrIsAtWorkIsNeverFolded() {
        val waiting = List(20) { card("a$it", BoardLane.Attention) }
        assertEquals(20, cardsOf(boardRows(waiting)).size)
        assertNull(foot(boardRows(waiting)))
        val active = List(5) { card("n$it") } + List(9) { card("w$it").copy(working = true) }
        val rows = boardRows(active)
        assertEquals(List(9) { "w$it" }, cardsOf(rows))
        assertEquals(BoardRow.More(BoardLane.Active, folded = 5, fresh = 0, opened = false), foot(rows))
    }

    @Test
    fun aFilterFoldsNothing() {
        val cards = finished(30).map { it.copy(title = "Fix the checkout") }
        val rows = boardRows(cards, BoardFilter(query = "checkout"))
        assertEquals(30, cardsOf(rows).size)
        assertNull(foot(rows))
    }

    @Test
    fun aRiderRidesInItsHostsTrayAsksFirstAndFinishedFolded() {
        val host = card("p", BoardLane.Active, 5.0)
        val asking = card("c1", BoardLane.Attention, 4.0).copy(host = "p", calls = true)
        val resting = card("c2", BoardLane.Active, 3.0).copy(host = "p")
        val running = card("c3", BoardLane.Active, 2.0).copy(host = "p", working = true)
        val done = card("c4", BoardLane.Finished, 1.0).copy(host = "p")
        val rows = boardRows(listOf(host, asking, resting, running, done))
        assertEquals(listOf("p"), cardsOf(rows))
        val tray = (rows[1] as BoardRow.Card).tray!!
        assertEquals(listOf(asking), tray.asks)
        assertEquals(listOf(running, resting), tray.rest)
        assertEquals(listOf(done), tray.finished)
        assertEquals(4, tray.total)
        assertEquals(1, tray.working)
        assertFalse(tray.open)
        assertTrue(tray.opens)
        // Its asks alone are on show already: nothing for a press to open.
        assertFalse((boardRows(listOf(host, asking))[1] as BoardRow.Card).tray!!.opens)
        val opened = boardRows(listOf(host, asking, resting, running, done), trays = TrayState(open = setOf("p"), finished = setOf("p")))
        assertTrue((opened[1] as BoardRow.Card).tray!!.open)
        assertTrue((opened[1] as BoardRow.Card).tray!!.finishedOpen)
    }

    @Test
    fun mineKeepsTheReadersOwnAndARiderWhoseHostIsOffStandsAlone() {
        val theirs = card("p", BoardLane.Active).copy(owner = "bob@example.com")
        val mine = card("c", BoardLane.Attention).copy(host = "p", owner = "Ada@Example.com")
        val unclaimed = card("u", BoardLane.Active)
        val rows = boardRows(listOf(theirs, mine, unclaimed), BoardFilter(owner = "ada@example.com"))
        assertEquals(listOf("c"), cardsOf(rows))
        assertNull((rows[1] as BoardRow.Card).tray)
        assertEquals(listOf("p", "u"), cardsOf(boardRows(listOf(theirs, mine, unclaimed))))
    }

    @Test
    fun theFilterReadsTitlesIdsAndWhatTheDaemonFoundSaid() {
        val checkout = card("crisp-basin-z86j", BoardLane.Active).copy(title = "Add Stripe checkout", branch = "agent/crisp-basin-z86j")
        val upload = card("sage-ridge-k2p1", BoardLane.Active).copy(title = "Retry the upload", sessionId = "4f1c-uuid")
        val cards = listOf(checkout, upload)
        assertEquals(listOf("crisp-basin-z86j"), cardsOf(boardRows(cards, BoardFilter(query = "stripe"))))
        assertEquals(listOf("crisp-basin-z86j"), cardsOf(boardRows(cards, BoardFilter(query = "CRISP-BASIN"))))
        // A branch, a session id or a link names its card whole; a common word inside an id does not.
        assertEquals(listOf("crisp-basin-z86j"), cardsOf(boardRows(cards, BoardFilter(query = "agent/crisp-basin-z86j"))))
        assertEquals(listOf("sage-ridge-k2p1"), cardsOf(boardRows(cards, BoardFilter(query = "https://x/agents/sage-ridge-k2p1?sandbox=s"))))
        assertEquals(listOf("sage-ridge-k2p1"), cardsOf(boardRows(cards, BoardFilter(query = "4F1C-UUID"))))
        assertEquals(emptyList<String>(), cardsOf(boardRows(cards, BoardFilter(query = "sage"))))
        // What the chats said, from the daemon, with what it quotes.
        val said = boardRows(cards, BoardFilter(query = "backoff", hits = mapOf("sage-ridge-k2p1" to AgentHit("sage-ridge-k2p1", "retry with backoff", by_user = false, more = 2u))))
        assertEquals(listOf("sage-ridge-k2p1"), cardsOf(said))
        assertEquals(Evidence("retry with backoff", listOf(11..17), byUser = false, more = 2), (said[1] as BoardRow.Card).evidence)
        // The space a keyboard leaves after a word is no part of it, nor of what the daemon is asked; one character
        // besides them filters nothing.
        assertEquals(listOf("crisp-basin-z86j"), cardsOf(boardRows(cards, BoardFilter(query = "Stripe "))))
        assertEquals("add stripe", BoardFilter(query = " add  stripe ").term)
        assertEquals(listOf("crisp-basin-z86j", "sage-ridge-k2p1"), cardsOf(boardRows(cards, BoardFilter(query = " a "))))
    }

    @Test
    fun aRiderThatMatchesBringsItsHostWithTheTrayShutUntilOpenedOrNamedById() {
        val host = card("p", BoardLane.Active).copy(title = "Orchestrate")
        val match = card("c1", BoardLane.Active).copy(host = "p", title = "Fix the checkout")
        val other = card("c2", BoardLane.Active).copy(host = "p", title = "Lint")
        val asking = card("c3", BoardLane.Attention).copy(host = "p", title = "Approve checkout", calls = true)
        val filter = BoardFilter(query = "checkout")
        val rows = boardRows(listOf(host, match, other, asking), filter)
        assertEquals(listOf("p"), cardsOf(rows))
        val tray = (rows[1] as BoardRow.Card).tray!!
        assertEquals(emptyList<BoardCard>(), tray.asks)
        assertEquals(listOf(asking, match), tray.rest)
        assertFalse(tray.open)
        assertFalse(tray.finishedOpen)
        assertTrue(tray.opens)
        // The header's count counts the host once instead of inflating by hidden riders.
        assertEquals(1, matchCount(listOf(host, match, other, asking), filter))

        val opened = boardRows(listOf(host, match, other, asking), filter, trays = TrayState(open = setOf("p")))
        assertTrue((opened[1] as BoardRow.Card).tray!!.open)

        val exact = boardRows(listOf(host, match, other), BoardFilter(query = "c1"))
        assertTrue((exact[1] as BoardRow.Card).tray!!.open)
    }

    @Test
    fun finishedRidersStayFoldedDuringSearchUntilUnrolled() {
        val host = card("p", BoardLane.Finished).copy(title = "Orchestrate")
        val done = List(5) { card("d$it", BoardLane.Finished).copy(host = "p", title = "Checkout slice $it") }
        val filter = BoardFilter(query = "checkout")
        val closed = (boardRows(listOf(host) + done, filter, trays = TrayState(open = setOf("p")))[1] as BoardRow.Card).tray!!
        assertEquals(5, closed.finished.size)
        assertTrue(closed.open)
        assertFalse(closed.finishedOpen)
        assertEquals(1, matchCount(listOf(host) + done, filter))

        val unrolled = (boardRows(listOf(host) + done, filter, trays = TrayState(open = setOf("p"), finished = setOf("p")))[1] as BoardRow.Card).tray!!
        assertTrue(unrolled.finishedOpen)
        val exact = (boardRows(listOf(host) + done, BoardFilter(query = "d3"))[1] as BoardRow.Card).tray!!
        assertTrue(exact.open)
        assertTrue(exact.finishedOpen)
    }

    @Test
    fun theArchiveIsItsHeadingAndItsCards() {
        val filed = listOf(card("x", BoardLane.Finished).copy(archived = true, title = "Old work"), card("y", BoardLane.Finished).copy(archived = true))
        assertEquals(listOf(BoardRow.Archive(2), BoardRow.Card(filed[0]), BoardRow.Card(filed[1])), archiveRows(filed))
        assertEquals(listOf(BoardRow.Archive(1), BoardRow.Card(filed[0], found = true)), archiveRows(filed, BoardFilter(query = "old")))
        // A rider that matches brings its host there too, as on the board.
        val rider = card("z", BoardLane.Finished).copy(archived = true, title = "Old tests", host = "y")
        assertEquals(listOf("x", "y"), cardsOf(archiveRows(filed + rider, BoardFilter(query = "old"))))
    }

    @Test
    fun aFilterFindsArchivedCardsUnderTheBoards() {
        val filed = listOf(card("x", BoardLane.Finished).copy(archived = true, title = "Old work"), card("y", BoardLane.Finished).copy(archived = true))
        assertEquals(listOf(BoardRow.Archive(1, open = false), BoardRow.Card(filed[0], found = true)), archiveHits(filed, BoardFilter(query = "old")))
        // Nothing found there says nothing, and the archive stays shut while nothing is looked for.
        assertEquals(emptyList<BoardRow>(), archiveHits(filed, BoardFilter(query = "new")))
        assertEquals(emptyList<BoardRow>(), archiveHits(filed, BoardFilter()))
    }

    @Test
    fun theNextTickIsWhenTheFirstClockChanges() {
        val now = 1_760_900_000_000L
        fun resting(agoMs: Long): BoardCard = card("r", BoardLane.Finished).copy(answeredAt = (now - agoMs).toDouble())
        // An age under an hour moves at its next minute, under a day at its next hour, and none waits past a minute.
        assertEquals(15_000L + 20, nextTick(listOf(resting(45_000)), now))
        assertEquals(30_000L + 20, nextTick(listOf(resting(2 * 3_600_000L - 30_000)), now))
        assertEquals(60_020L, nextTick(listOf(resting(2 * 3_600_000L + 5_000)), now))
        // A running turn's clock moves at its next second in its first minute, then at its next minute, counted from when it started.
        val running = card("w", BoardLane.Active).copy(working = true, startedAt = (now - 4_250).toDouble())
        assertEquals(750L + 20, nextTick(listOf(resting(45_000), running), now))
        assertEquals(55_750L + 20, nextTick(listOf(running.copy(startedAt = (now - 64_250).toDouble())), now))
        // Nothing on the board: once a minute, in case one arrives.
        assertEquals(60_020L, nextTick(emptyList(), now))
    }

    @Test
    fun whatWaitsElsewhereHeadsTheAttentionLaneOrTheBoard() {
        val asking = card("a1", BoardLane.Attention)
        val busy = card("v1", BoardLane.Active)
        val elsewhere = BoardRow.Elsewhere(2, "website", 1)
        assertEquals(
            listOf(BoardRow.Lane(BoardLane.Attention, 1), elsewhere, BoardRow.Card(asking), BoardRow.Lane(BoardLane.Active, 1), BoardRow.Card(busy)),
            boardRows(listOf(asking, busy), elsewhere = elsewhere),
        )
        // No Attention lane: it heads the board; nothing on the board: it is the board.
        assertEquals(listOf(elsewhere, BoardRow.Lane(BoardLane.Active, 1), BoardRow.Card(busy)), boardRows(listOf(busy), elsewhere = elsewhere))
        assertEquals(listOf<BoardRow>(elsewhere), boardRows(emptyList(), elsewhere = elsewhere))
        // A filter narrows this sandbox alone: the line is off while it filters.
        assertEquals(emptyList<BoardRow>(), boardRows(listOf(busy), BoardFilter(query = "nothing here"), elsewhere = elsewhere))
    }

    @Test
    fun whatWaitsElsewhereCountsTheOtherSandboxesThatAsk() {
        val sandboxes = listOf(sandboxRow("s1", "acme-shop"), sandboxRow("s2", "website"), sandboxRow("s3", "docs-site"))
        fun waits(id: String, needs: UInt?) = SandboxWaiting(sandbox = id, needsYou = needs, asleep = false)
        // The open one's own, and those asking nothing (or not read yet), are not counted.
        assertNull(elsewhereOf(listOf(waits("s1", 3u), waits("s2", 0u), waits("s3", null)), sandboxes, open = "s1"))
        // One sandbox asking: named, and the one its Show opens.
        assertEquals(BoardRow.Elsewhere(2, "website", 1, "s2"), elsewhereOf(listOf(waits("s1", 3u), waits("s2", 2u)), sandboxes, open = "s1"))
        // Several: counted together, by how many sandboxes.
        assertEquals(BoardRow.Elsewhere(5, null, 2), elsewhereOf(listOf(waits("s2", 2u), waits("s3", 3u)), sandboxes, open = "s1"))
    }

    private fun draft(id: String, text: String, vararg files: String) = DraftCard(agent = id, words = DraftWords(text, files.toList()), since = 1.0)

    private val gauge = Gauge(ProviderUsage(id = "claude", label = "Claude Code", accounts = emptyList()), AccountUsage(id = "a", state = AccountStanding.Ready, limits = emptyList()), emptyList())

    // What is left comes first, then what needs the reader, then their own words waiting to be sent, then the rest.
    @Test
    fun theDraftsFollowWhatNeedsTheReader() {
        val cards = listOf(card("a1", BoardLane.Attention), card("v1", BoardLane.Active))
        val elsewhere = BoardRow.Elsewhere(2, "website", 1, "sb2")
        val one = draft("d1", "Rename the module")
        assertEquals(
            listOf(
                BoardRow.Usage(listOf(gauge)),
                BoardRow.Lane(BoardLane.Attention, 1),
                elsewhere,
                BoardRow.Card(cards[0]),
                BoardRow.Drafts(1),
                BoardRow.Draft(one),
                BoardRow.Lane(BoardLane.Active, 1),
                BoardRow.Card(cards[1]),
            ),
            boardRows(cards, elsewhere = elsewhere, drafts = listOf(one), usage = listOf(gauge)),
        )
        assertEquals(listOf(elsewhere, BoardRow.Drafts(1), BoardRow.Draft(one)), boardRows(emptyList(), elsewhere = elsewhere, drafts = listOf(one)))
    }

    @Test
    fun aFilterFindsADraftByItsWordsAndPutsTheLimitsAway() {
        val drafts = listOf(draft("d1", "Rename the module"), draft("d2", "Fix the login"))
        val filter = BoardFilter("login")
        assertEquals(listOf(BoardRow.Drafts(1), BoardRow.Draft(drafts[1])), boardRows(emptyList(), filter, drafts = drafts, usage = listOf(gauge)))
        assertEquals(1, matchCount(emptyList(), filter, drafts))
    }

    @Test
    fun aDraftReadsAsItsWordsOnOneLineOrItsFirstFile() {
        assertEquals("Hi there, rename it", draft("d", " Hi there,\n\nrename it ").said())
        assertEquals("shot.png", draft("d", " ", ".intentic/uploads/shot.png").said())
    }
}
