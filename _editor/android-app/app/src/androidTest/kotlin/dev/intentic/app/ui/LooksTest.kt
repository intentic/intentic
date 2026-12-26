package dev.intentic.app.ui

import android.content.res.Configuration
import android.graphics.Color
import android.view.ContextThemeWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.intentic.app.R
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Each look finds its own set of colours, whatever the phone's own setting. */
@RunWith(AndroidJUnit4::class)
class LooksTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private val before = Looks.name

    private fun wearing(look: String): ContextThemeWrapper {
        Looks.choose(look, null)
        return ContextThemeWrapper(app, R.style.Theme_Intentic).also { Looks.apply(it, app.resources.configuration) }
    }

    @After fun back() = Looks.choose(before, null)

    @Test fun sunsetIsSlateAndDarkIsStone() {
        val sunset = wearing("sunset")
        val dark = wearing("dark")
        assertTrue(Looks.dusk(sunset))
        assertFalse(Looks.dusk(dark))
        val slate = sunset.getColor(R.color.card)
        val stone = dark.getColor(R.color.card)
        assertTrue("slate is blue: ${Integer.toHexString(slate)}", Color.blue(slate) > Color.red(slate))
        assertTrue("stone is brown: ${Integer.toHexString(stone)}", Color.red(stone) > Color.blue(stone))
        // The words are the same pale cream in both.
        assertEquals(dark.getColor(R.color.content), sunset.getColor(R.color.content))
    }

    @Test fun sunsetIsNightInEverythingItDoesNotSay() {
        val sunset = wearing("sunset")
        assertEquals(Configuration.UI_MODE_NIGHT_YES, sunset.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK)
        assertNotEquals(wearing("light").getColor(R.color.device_card), sunset.getColor(R.color.device_card))
        assertEquals(sunset.getColor(R.color.card), sunset.getColor(R.color.device_card))
    }
}
