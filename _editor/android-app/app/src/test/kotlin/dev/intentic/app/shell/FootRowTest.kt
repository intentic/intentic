package dev.intentic.app.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class FootRowTest {
    // The dock's own numbers, at one pixel a dp: five tabs want 408.
    private fun row(room: Int, wanted: Int = 408, asks: Boolean = true) = footRow(room, wanted, side = 60, gap = 8, least = 260, most = 440, asks = asks)

    @Test
    fun onAPhoneOneOfThemIsOpenBesideTheOthersCircle() {
        for (room in listOf(336, 380)) assertEquals(FootRow(width = room, tabs = room - 68, line = room - 68, folds = true), row(room))
    }

    @Test
    fun aGuestsTwoTabsLeaveTheLineTheWholeRow() {
        assertEquals(FootRow(width = 380, tabs = 312, line = 312, folds = true), row(380, wanted = 168))
        // Wide enough for both, they stand side by side.
        assertEquals(FootRow(width = 480, tabs = 168, line = 304, folds = false), row(480, wanted = 168))
    }

    @Test
    fun aTabletShowsBothAndTheLineStopsGrowing() {
        val row = row(1200)
        assertFalse(row.folds)
        assertEquals(408, row.tabs)
        assertEquals(440, row.line)
        assertEquals(408 + 8 + 440, row.width)
    }

    @Test
    fun withNothingToAskTheTabsHaveTheRow() {
        assertEquals(FootRow(width = 380, tabs = 380, line = 0, folds = false), row(380, asks = false))
        assertEquals(FootRow(width = 408, tabs = 408, line = 0, folds = false), row(700, asks = false))
    }
}
