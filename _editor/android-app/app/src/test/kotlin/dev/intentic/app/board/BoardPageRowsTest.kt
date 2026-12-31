package dev.intentic.app.board

import dev.intentic.app.boardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardGroup
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The board with what the web page says of it: its other cards among the agents, and its words on the agents' own. */
class BoardPageRowsTest {
    private fun paged(id: String, lane: String = "attention", at: String = PageCard.OVER, title: String = id) = PageCard(id, lane, at, title = title)

    // A row a line, by what it is: `# lane`, `= group`, `~ page card`, `… pile`, or an agent's id.
    private fun read(rows: List<BoardRow>) = rows.map { row ->
        when (row) {
            is BoardRow.Lane -> "# ${row.lane}"
            is BoardRow.Group -> "= ${row.group} ${row.count}"
            is BoardRow.Paged -> "~ ${row.card.id}"
            is BoardRow.Pile -> "… ${row.folded}"
            is BoardRow.Card -> row.card.id
            else -> row.toString()
        }
    }

    @Test
    fun aPagesCardStandsWhereThePageSaysOverUnderOrInUpNext() {
        val cards = listOf(boardCard("asks", BoardLane.Attention), boardCard("works"), boardCard("later").copy(group = CardGroup.Next))
        val beside = Beside(
            cards = listOf(paged("wake"), paged("post", at = PageCard.UNDER), paged("run", "active"), paged("list", "active", PageCard.NEXT), paged("elsewhere", "somewhere new")),
        )
        assertEquals(
            listOf("# Attention", "~ wake", "asks", "~ post", "# Active", "~ run", "works", "= Next 2", "~ list", "later"),
            read(boardRows(cards, beside = beside)),
        )
        assertEquals(
            listOf("# Attention", "~ wake", "asks", "~ post", "# Active", "~ run", "works", "= Next 2"),
            read(boardRows(cards, beside = beside, folds = setOf(CardGroup.Next))),
        )
        // A lane with none of the agents is there for the page's card.
        assertEquals(listOf("# Attention", "~ wake"), read(boardRows(emptyList(), beside = Beside(listOf(paged("wake"))))))
    }

    @Test
    fun aPileStandsBehindOnePressAndASearchOpensIt() {
        val cards = listOf(paged("a"), paged("b").copy(pile = "asks"), paged("c").copy(pile = "asks"))
        assertEquals(listOf("# Attention", "~ a", "… 2"), read(boardRows(emptyList(), beside = Beside(cards))))
        assertEquals(listOf("# Attention", "~ a", "~ b", "~ c", "… 0"), read(boardRows(emptyList(), beside = Beside(cards, piles = setOf("asks")))))
        assertEquals(listOf("# Attention", "~ c"), read(boardRows(emptyList(), BoardFilter("post"), beside = Beside(cards.dropLast(1) + cards.last().copy(title = "Post it")))))
    }

    @Test
    fun aCardShowsItsLinesAtRestAndMoreOfThemWithEachPress() {
        val list = paged("list", "active").copy(rows = List(30) { PageRow("$it", "Change $it") }, rest = 3, beyond = 5)
        fun row(pages: Int = 0, filter: BoardFilter = BoardFilter()) =
            boardRows(emptyList(), filter, beside = Beside(listOf(list), lines = mapOf("list" to pages), waits = { _, line -> line == "2" })).filterIsInstance<BoardRow.Paged>().single()
        assertEquals(listOf(3, 27, 32), row().run { listOf(lines.size, folded, more) })
        assertEquals(setOf<String?>("2"), row().waiting)
        assertEquals(listOf(23, 7, true), row(1).run { listOf(lines.size, folded, opened) })
        // Only what a search found of it, with nothing said to be left.
        assertEquals(listOf("Change 17") to 0, row(filter = BoardFilter("17")).run { lines.map(PageRow::title) to more })
    }

    @Test
    fun aCardOfWhatCanWaitStandsShutUntilAPressShowsIt() {
        val wait = paged("can-wait", at = PageCard.UNDER).copy(rows = List(2) { PageRow("$it", "Bump $it") }, rest = 0)
        fun row(pages: Int) = boardRows(emptyList(), beside = Beside(listOf(wait), lines = mapOf("can-wait" to pages))).filterIsInstance<BoardRow.Paged>().single()
        assertEquals(listOf(0, 2, false), row(0).run { listOf(lines.size, more, opened) })
        assertEquals(listOf(2, 0, true), row(1).run { listOf(lines.size, more, opened) })
    }

    @Test
    fun aSearchReadsThePagesWordsAndPutsWhatIsNamedFirst() {
        val cards = listOf(boardCard("one", title = "Fix the login"), boardCard("two", title = "Docs"), boardCard("three", title = "Copy"))
        val beside = Beside(listOf(paged("wake", title = "Watch inwin")), mapOf("two" to PageFace("two", facts = "Opus 5.6 · inwin"), "three" to PageFace("three", title = "Inwin nightly")))
        val filter = BoardFilter("inwin")
        val rows = boardRows(cards, filter, beside = beside)
        assertEquals(listOf("# Attention", "~ wake", "# Active", "three", "two"), read(rows))
        // What only its line of facts holds is quoted, since the card says it small.
        assertEquals(listOf(null, "Opus 5.6 · inwin"), rows.filterIsInstance<BoardRow.Card>().map { it.evidence?.text })
        assertEquals(3, matchCount(cards, filter, beside = beside))
        // The reader's own unsent words find the agent they were written to.
        assertEquals(listOf("one"), boardRows(cards, BoardFilter("retry"), unsent = mapOf("one" to "and retry it")).filterIsInstance<BoardRow.Card>().map { it.card.id })
    }

    @Test
    fun whatARunOfCardsRunsOnIsSaidOnce() {
        val cards = listOf(boardCard("a"), boardCard("b"), boardCard("c"), boardCard("d"))
        val faces = listOf("a", "b", "d").associateWith { PageFace(it, facts = if (it == "d") "Sonnet" else "Opus") }
        val rows = boardRows(cards, beside = Beside(faces = faces)).filterIsInstance<BoardRow.Card>()
        assertEquals(listOf(false, true, false, false), rows.map { it.again })
    }

    @Test
    fun aTrayHoldsWhatThePageSaysRunsThereAndKeepsAnEndingNotReadOutOfTheFold() {
        val cards = listOf(boardCard("host", working = true), boardCard("new", BoardLane.Finished).copy(host = "host"), boardCard("old", BoardLane.Finished).copy(host = "host"))
        val faces = mapOf(
            "host" to PageFace("host", tray = listOf(PageRow("child:1", "Read the docs"))),
            "new" to PageFace("new", rides = PageFace.Rides(news = true)),
        )
        val tray = boardRows(cards, beside = Beside(faces = faces), trays = TrayState(open = setOf("host"))).filterIsInstance<BoardRow.Card>().single().tray!!
        assertEquals(listOf("new"), tray.rest.map { it.id })
        assertEquals(listOf("old"), tray.finished.map { it.id })
        assertEquals(3, tray.total)
        assertEquals(1, tray.working)
        assertTrue(tray.opens)
        // Its page alone gives a card a tray.
        assertEquals(1, boardRows(cards.take(1), beside = Beside(faces = faces)).filterIsInstance<BoardRow.Card>().single().tray?.total)
        assertNull(boardRows(cards.take(1)).filterIsInstance<BoardRow.Card>().single().tray)
    }

    @Test
    fun routinesReadByNameAndAFaceNamesThem() {
        val cards = List(3) { boardCard("r$it", BoardLane.Finished, 9.0 - it, title = "Run $it").copy(group = CardGroup.Routines) }
        val faces = mapOf("r0" to PageFace("r0", title = "weekly report"), "r2" to PageFace("r2", title = "Docs watch"))
        assertEquals(listOf("# Finished", "= Routines 3", "r2", "r1", "r0"), read(boardRows(cards, beside = Beside(faces = faces))))
    }

    @Test
    fun aCardFiledAwayTakesWhatSettledInItsTrayAndBringsItAllBack() {
        val done = boardCard("done", BoardLane.Finished).copy(clearable = true)
        val riders = listOf(boardCard("settled", BoardLane.Finished).copy(host = "done", clearable = true), boardCard("busy", working = true).copy(host = "done"))
        assertEquals(listOf("done", "settled"), clearableIds(listOf(done) + riders, BoardFilter()))
        val filed = (listOf(done) + riders).map { it.copy(archived = true) }
        assertEquals(listOf("settled", "busy"), familyOf(filed[0], filed))
        assertEquals(listOf(BoardRow.Archive(1)), archiveRows(filed).filterIsInstance<BoardRow.Archive>())
    }

    @Test
    fun earlierChatsStandLastOfWhatASearchFoundAFewOfThemAtRest() {
        val found = paged("earlier", "finished", PageCard.UNDER).copy(rows = List(9) { PageRow("$it", "Chat $it") }, rest = 5)
        val row = earlierRows(found, BoardFilter("chat"), Beside()).single() as BoardRow.Paged
        assertEquals(listOf(5, 4), listOf(row.lines.size, row.folded))
        assertEquals(emptyList<BoardRow>(), earlierRows(found, BoardFilter(), Beside()))
        assertEquals(emptyList<BoardRow>(), earlierRows(null, BoardFilter("chat"), Beside()))
    }

    @Test
    fun capitalsCountOnlyWhenTheReaderSaysSo() {
        val cards = listOf(boardCard("a").copy(title = "Fix the API"), boardCard("b").copy(title = "An apiary"))
        assertEquals(listOf("# Active", "a", "b"), read(boardRows(cards, BoardFilter("api"))))
        assertEquals(listOf("# Active", "a"), read(boardRows(cards, BoardFilter("API", matchCase = true))))
    }

    @Test
    fun theDraftsFoldUnderTheirHeadingAndASearchBringsThemBack() {
        val draft = dev.intentic.app.core.DraftCard("d", dev.intentic.app.core.DraftWords("Fix the checkout", emptyList()), 1.0)
        assertEquals(listOf(BoardRow.Drafts(1, folded = true)), boardRows(emptyList(), drafts = listOf(draft), draftsShut = true))
        assertEquals(listOf(BoardRow.Drafts(1), BoardRow.Draft(draft)), boardRows(emptyList(), BoardFilter("checkout"), drafts = listOf(draft), draftsShut = true))
    }

    @Test
    fun theArchiveOffersToDeleteAllOfItOnlyWholeAndWithSomethingInIt() {
        val filed = listOf(boardCard("old").copy(archived = true, title = "Old"))
        fun offers(cards: List<dev.intentic.app.core.BoardCard>, filter: BoardFilter = BoardFilter(), purges: Boolean = true) =
            (archiveRows(cards, filter, purges = purges).first() as BoardRow.Archive).purges
        assertTrue(offers(filed))
        assertEquals(listOf(false, false, false), listOf(offers(emptyList()), offers(filed, BoardFilter("old")), offers(filed, purges = false)))
    }
}
