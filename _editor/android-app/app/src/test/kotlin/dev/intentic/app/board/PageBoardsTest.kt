package dev.intentic.app.board

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageBoardsTest {
    private val run = PageCard(id = "run", lane = "active", title = "Nightly", busy = true, failure = "Offline", rows = listOf(PageRow("step", "Build", busy = true)))
    private val face = PageFace(agent = "a", facts = "Opus 5.6", busy = true, tray = listOf(PageRow("child", "Read", failure = "Gone")))

    @After
    fun signedOut() = PageBoards.forget()

    @Test
    fun aCardOrAFaceThisAppCannotReadIsLeftOutAndTheRestAreDrawn() {
        val told = PageBoards.read(
            """{"cards":[{"id":"a","lane":"active","title":"One","newer":1},{"id":"b"},7],"count":2,"stands":["x",3],"faces":[{"agent":"a","facts":"Opus"},{"facts":"nobody's"}]}""",
        )
        assertEquals(listOf("a"), told.cards.map(PageCard::id))
        assertEquals(mapOf("a" to PageFace("a", facts = "Opus")), told.faces)
        assertEquals(2, told.count)
        assertEquals(PageBoard(), PageBoards.read("not json"))
        assertEquals(PageBoard(), PageBoards.read("[]"))
    }

    // Presses and refusals are true while the page looks, and a conversation it left out may be asking something by now.
    @Test
    fun aSandboxThePageLeftKeepsItsCardsAtRestAndLeavesNoConversationOut() {
        PageBoards.heard("one", PageBoard(cards = listOf(run), count = 1, stands = setOf("x"), faces = mapOf("a" to face)))
        assertTrue(PageBoards.of("one").cards.single().busy)
        PageBoards.heard("two", PageBoard())
        val left = PageBoards.of("one")
        assertEquals(PageBoard(cards = listOf(run.copy(busy = false, failure = null, rows = listOf(PageRow("step", "Build")))), count = 1, faces = mapOf("a" to face.copy(busy = false, tray = listOf(PageRow("child", "Read"))))), left)
    }

    // The board asks the page for them by the words it searches, and draws them only while those are still the words.
    @Test
    fun theEarlierChatsASearchFoundAreKeptWithTheWordsTheyWereFoundBy() {
        var told = 0
        val stop = PageBoards.observe { told += 1 }
        val card = PageCard("earlier", "finished", PageCard.UNDER, title = "In earlier chats")
        PageBoards.found("one", "checkout", card)
        assertEquals(PageBoards.Earlier("one", "checkout", card), PageBoards.earlier)
        PageBoards.found("one", "checkout 2", null)
        assertEquals(null, PageBoards.earlier?.card)
        assertEquals(2, told)
        stop()
    }

    @Test
    fun aPressWaitsForThePageOnceAndIsLetGoWhenThePageIsLost() {
        PageBoards.press("one", "run", "stop")
        PageBoards.press("one", "run", "stop")
        assertTrue(PageBoards.waits("one", "run", null))
        assertFalse(PageBoards.waits("one", "run", "step"))
        assertFalse(PageBoards.waits("two", "run", null))
        PageBoards.lost()
        assertFalse(PageBoards.waits("one", "run", null))
    }
}
