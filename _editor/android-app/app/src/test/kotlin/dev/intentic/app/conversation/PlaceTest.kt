package dev.intentic.app.conversation

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaceTest {
    private fun place(row: Int) = Place(row, at = 0, down = 0)

    @Test
    fun aRowIsFoundWhereverThePageStarts() {
        // Read in row 57 of the whole conversation, which opens again with its rows from 40 on.
        assertEquals(17, place(57).among(first = 40, count = 30, more = true))
        // From further down it is in a page above, and is the same row once that has come.
        assertEquals(Place.OLDER, place(57).among(first = 80, count = 30, more = true))
        assertEquals(17, place(57).among(first = 40, count = 70, more = true))
        assertEquals(0, place(0).among(first = 0, count = 1, more = false))
    }

    @Test
    fun aRowThatIsNoLongerThereIsNotLookedForForEver() {
        assertEquals(Place.GONE, place(57).among(first = 60, count = 30, more = false))
        assertEquals(Place.GONE, place(57).among(first = 0, count = 57, more = false))
    }
}
