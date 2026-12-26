package dev.intentic.app.shell

import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.sandboxRow
import dev.intentic.app.state.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShellTest {
    private fun on(role: String) = Snapshot().with(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(sandboxRow("s1", "one", role)), open = "s1")))

    @Test
    fun theDockHoldsTheTabsTheReadersTierCanOpen() {
        assertEquals(setOf(Tab.AGENTS, Tab.MORE), tabsFor(Snapshot()))
        assertEquals(setOf(Tab.AGENTS, Tab.MORE), tabsFor(on("guest")))
        assertEquals(setOf(Tab.AGENTS, Tab.WORKSPACE, Tab.MESSAGES, Tab.MORE), tabsFor(on("writer")))
        assertEquals(Tab.entries.toSet(), tabsFor(on("maintainer")))
        assertEquals(Tab.entries.toSet(), tabsFor(on("owner")))
    }

    @Test
    fun moreOffersOnlyThePlacesTheReadersTierCanOpen() {
        fun paths(role: String?) = boxPlaces(role).map(BoxPlace::path)
        val all = listOf("/terminal", "/devices", "/browsers", "/capabilities", "/sandbox")
        assertEquals(all, paths("owner"))
        assertEquals(all, paths("maintainer"))
        assertEquals(listOf("/browsers", "/sandbox"), paths("writer"))
        assertEquals(listOf("/browsers", "/sandbox"), paths("viewer"))
        assertEquals(listOf("/sandbox"), paths("guest"))
    }

    @Test
    fun theDockGoesOnARunTowardTheEndAndComesBackOnOneBack() {
        val turn = ScrollTurn(far = 24)
        assertEquals(null, turn.scrolled(10, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(10, atStart = false, atEnd = false))
        assertEquals(true, turn.scrolled(10, atStart = false, atEnd = false))
        // A tremor back starts a run of its own, which turns nothing until it is as long.
        assertEquals(null, turn.scrolled(-5, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(8, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(-20, atStart = false, atEnd = false))
        assertEquals(false, turn.scrolled(-10, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(0, atStart = false, atEnd = false))
    }

    @Test
    fun theDockComesBackAtEitherEnd() {
        val turn = ScrollTurn(far = 24)
        assertEquals(true, turn.scrolled(100, atStart = false, atEnd = false))
        assertEquals(false, turn.scrolled(30, atStart = false, atEnd = true))
        assertEquals(false, turn.scrolled(0, atStart = true, atEnd = false))
    }

    @Test
    fun aDockNameShrinksThenGivesUpWordsButNeverItsFirst() {
        // Ten units a character at size 11.
        val wide = { text: String -> text.length * 10f }
        assertEquals("Agents" to 11f, fitName("Agents", room = 60f, base = 11f, least = 9.5f, wide = wide))
        assertEquals("Messages" to 11f * 60 / 80, fitName("Messages", room = 60f, base = 11f, least = 8f, wide = wide))
        assertEquals("Espacio" to 11f * 60 / 70, fitName("Espacio de trabajo", room = 60f, base = 11f, least = 9.5f, wide = wide))
        assertEquals("Przestrzeń" to 11f * 60 / 100, fitName("Przestrzeń robocza", room = 60f, base = 11f, least = 9.5f, wide = wide))
    }

    @Test
    fun aDockNameIsWholeAtEveryTextSize() {
        // "Messages" is 48 wide at 11, a tile's room 54: whole up to 12.4.
        val room = 54f
        for (scale in listOf(0.85f, 1f, 1.15f, 1.3f, 1.5f, 2f)) {
            val base = dockType(11f * scale, 11f, most = 1.3f)
            val least = dockType(9.5f * scale, 9.5f, most = 1f)
            val (words, size) = fitName("Messages", room, base, least) { it.length * 6f * base / 11f }
            // What the dock draws it at (fitNames), and how wide that is.
            val drawn = maxOf(size, least)
            assertEquals("Messages", words)
            assertTrue("cut short at $scale", "Messages".length * 6f * drawn / 11f <= room + 0.01f)
            assertTrue("above its cap at $scale", drawn <= base)
        }
    }

    @Test
    fun aPathThatIsATabsOwnOpensInThatTab() {
        val all = Tab.entries.toSet()
        assertEquals(Tab.MESSAGES, tabFor("/messages", all))
        assertEquals(Tab.WORKSPACE, tabFor("/workspace?panel=changes&sandbox=a", all))
        assertEquals(Tab.WORKSPACE, tabFor("/workspace/src/a.ts#L3", all))
        assertEquals(Tab.RUN, tabFor("/ext/run", all))
        assertEquals(null, tabFor("/ext/runs", all))
        assertEquals(null, tabFor("/sandbox/models", all))
        // A tab this reader does not have.
        assertEquals(null, tabFor("/ext/run", setOf(Tab.AGENTS, Tab.WORKSPACE, Tab.MORE)))
    }

    // A page loading as the app moved to another sandbox says its route after the switch.
    @Test
    fun aTabKeepsOnlyRoutesOfTheOpenSandbox() {
        val sandboxes = listOf(sandboxRow("cm1mig000", "mig"), sandboxRow("cm2shinobi", "Shinobi Society"))
        fun kept(path: String) = ofSandbox(path, "cm2shinobi", sandboxes)
        assertTrue(kept("/workspace/src/a.ts?sandbox=cm2shinobi#L3"))
        assertFalse(kept("/workspace?sandbox=cm1mig000"))
        // An address naming it by its name and the tail of its id, and one naming none.
        assertTrue(kept("/workspace?sandbox=shinobi-society-hinobi"))
        assertFalse(kept("/workspace?sandbox=mig-mig000"))
        assertTrue(kept("/settings/appearance"))
    }

    @Test
    fun aPlaceNoTabHoldsIsMarkedAsMores() {
        // The account opened from the board's avatar: Agents under it is not where it is.
        assertEquals(Tab.MORE, tileFor(Tab.AGENTS, over = true))
        assertEquals(Tab.MORE, tileFor(Tab.MORE, over = true))
        for (tab in Tab.entries) assertEquals(tab, tileFor(tab, over = false))
    }

    @Test
    fun theDockStepsAsidePastTheContactListAndNotOnIt() {
        assertTrue(pastList("/messages/c1?sandbox=a"))
        assertTrue(pastList("/messages/c1?info=1&sandbox=a"))
        assertTrue(pastList("/messages?add=1&sandbox=a"))
        assertFalse(pastList("/messages?sandbox=a"))
        assertFalse(pastList("/messages/"))
        assertFalse(pastList("/workspace/messages/c1"))
        assertFalse(pastList(""))
    }

    @Test
    fun aListStandsBesideItsConversationOnATabletAlone() {
        assertTrue(takesTurns(width = 384, short = 384))
        // A phone on its side, as wide as a small tablet.
        assertTrue(takesTurns(width = 854, short = 384))
        assertFalse(takesTurns(width = 800, short = 600))
    }

    @Test
    fun backStandsOnATabsFirstPageBeforeItLeavesTheTab() {
        assertTrue(pastFirst(Spot("/workspace/src/a.ts?sandbox=a", deep = true), "/workspace?sandbox=a"))
        assertTrue(pastFirst(Spot("/workspace?dir=src&sandbox=a", deep = true), "/workspace?sandbox=a"))
        // Come back to the first page by a link on the page.
        assertFalse(pastFirst(Spot("/workspace?sandbox=a", deep = true), "/workspace"))
        // The first page, where it landed under another address of its own.
        assertFalse(pastFirst(Spot("/ext/run?tab=processes&sandbox=a", deep = false), "/ext/run?sandbox=a"))
    }

    @Test
    fun aPlaceKeepsTheWordPressedForItUntilItsPageGoesDeeper() {
        assertEquals("Sandbox settings", placeName("Sandbox settings", deep = false, head = "Settings", route = "Sandbox"))
        assertEquals("Models", placeName("Sandbox settings", deep = true, head = "Models", route = "Sandbox"))
        assertEquals("Sandbox", placeName("Sandbox settings", deep = true, head = "", route = "Sandbox"))
        assertEquals("Launch plan", placeName("", deep = false, head = "Launch plan", route = ""))
        assertEquals("", placeName("", deep = false, head = "", route = ""))
    }

    @Test
    fun aSheetOverTheFirstPageIsNoOtherPage() {
        val spot = Spot("/sandbox")
        spot.routed("/sandbox/overview?sandbox=a", step = false, kept = false)
        // The page says its route again as a sheet opens on it: Back is the page's, and the bar keeps the word pressed.
        spot.routed("/sandbox/overview?sandbox=a", step = true, kept = false)
        assertFalse(spot.deep)
        // A page gone to from there is another one, with a sheet of its own or without, until Back returns.
        spot.routed("/sandbox/agent?sandbox=a", step = true, kept = false)
        assertTrue(spot.deep)
        spot.routed("/sandbox/agent?sandbox=a", step = true, kept = false)
        assertTrue(spot.deep)
        spot.routed("/sandbox/overview?sandbox=a", step = false, kept = false)
        assertFalse(spot.deep)
        // One the page was put back on past its first.
        spot.routed("/sandbox/agent?sandbox=a", step = false, kept = true)
        assertTrue(spot.deep)
    }

    @Test
    fun aBadgePastNinetyNineSaysSo() {
        assertEquals("7", badgeFigure(7))
        assertEquals("99", badgeFigure(99))
        assertEquals("99+", badgeFigure(100))
    }
}
