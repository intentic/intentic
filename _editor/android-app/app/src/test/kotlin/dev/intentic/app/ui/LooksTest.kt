package dev.intentic.app.ui

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class LooksTest {
    private val before = Looks.name

    @After fun back() = Looks.choose(before, null)

    private fun worn(said: String): Pair<String, Boolean> {
        Looks.choose(said, null)
        return Looks.name to Looks.night
    }

    @Test fun onlyLightIsDay() {
        assertEquals(listOf("sunset" to true, "light" to false, "dark" to true, "silver" to true), listOf("sunset", "light", "dark", "silver").map(::worn))
    }

    /** What a phone kept before 2026-12-31, or a page from then says. */
    @Test fun systemIsSunsetNow() {
        worn("light")
        assertEquals("sunset" to true, worn("system"))
        assertEquals("dark" to true, worn("sanctum"))
    }

    @Test fun aWordItDoesNotKnowChangesNothing() {
        worn("light")
        assertEquals("light" to false, worn("neon"))
    }
}
