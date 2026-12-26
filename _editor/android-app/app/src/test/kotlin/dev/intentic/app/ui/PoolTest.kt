package dev.intentic.app.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PoolTest {
    // A phone's window, 1000 px high: the horizon stands from 460 to 860.
    private fun light(vararg plates: Pair<Float, Float>) = Pool.between(plates.toList(), 450f, 1000f)

    @Test fun aBoardOfCardsIsReadOverThePictureAtRest() {
        assertEquals(0f, light(100f to 440f, 450f to 640f, 650f to 900f).strength)
    }

    @Test fun anEmptyBoardIsLitWholeInTheMiddleOfTheHorizon() {
        val light = light()
        assertEquals(1f, light.strength)
        assertEquals(660f, light.y)
    }

    @Test fun theLightStandsWhereTheCardsLeaveRoomAndGrowsWithIt() {
        val few = light(0f to 560f)
        val fewer = light(0f to 500f)
        assertEquals(710f, few.y)
        assertTrue(few.strength > 0f && fewer.strength > few.strength && fewer.strength < 1f)
    }

    @Test fun cardsOverOneAnotherAndPastTheHorizonHideItOnce() {
        val apart = light(300f to 600f, 900f to 990f)
        val over = light(300f to 600f, 480f to 560f, 900f to 990f)
        assertEquals(apart.strength, over.strength)
        assertEquals(730f, over.y)
    }

    @Test fun onItsSideThePictureIsTallerThanTheWindow() {
        // 2000 by 900: the picture is 1125 high and starts 112.5 above the window.
        assertEquals((405f + 855f) / 2, Pool.between(emptyList(), 2000f, 900f).y, 0.01f)
    }
}
