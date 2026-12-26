package dev.intentic.app.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.ContextThemeWrapper
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.intentic.app.R
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Sunset's picture behind the board: read off the main thread, for a window that may not have its size yet. */
@RunWith(AndroidJUnit4::class)
class DuskTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val before = Looks.name

    private fun ui(look: String): Ui {
        Looks.choose(look, null)
        val app = instrumentation.targetContext
        return Ui(ContextThemeWrapper(app, R.style.Theme_Intentic).also { Looks.apply(it, app.resources.configuration) })
    }

    @After fun back() = Looks.choose(before, null)

    private fun drawn(dusk: Dusk): Bitmap = Bitmap.createBitmap(90, 195, Bitmap.Config.ARGB_8888).also {
        instrumentation.runOnMainSync { dusk.draw(Canvas(it)) }
    }

    private fun warmth(picture: Bitmap): Int {
        val at = picture.getPixel(45, 118)
        return Color.red(at) - Color.blue(at)
    }

    /** (2026-12-26) A board behind another screen, never drawn, was lit all the same: that ended the app. */
    @Test
    fun aBoardLitBeforeItIsDrawnComesUpLit() {
        lateinit var dusk: Dusk
        instrumentation.runOnMainSync {
            val ui = ui("sunset")
            dusk = requireNotNull(ui.dusk(View(ui.context)))
            dusk.light(Pool(120f, 1f))
        }
        Thread.sleep(300)
        instrumentation.runOnMainSync { dusk.setBounds(0, 0, 90, 195) }
        val plain = drawn(dusk)
        assertEquals(255, Color.alpha(plain.getPixel(0, 0)))
        // Read, and its light come up over it.
        val until = System.currentTimeMillis() + 15_000
        while (warmth(drawn(dusk)) < 40 && System.currentTimeMillis() < until) Thread.sleep(200)
        assertTrue("the horizon is lit: ${warmth(drawn(dusk))}", warmth(drawn(dusk)) >= 40)
    }

    @Test
    fun onlySunsetHasIt() {
        assertNotNull(ui("sunset").run { dusk(View(context)) })
        assertNull(ui("dark").run { dusk(View(context)) })
        assertNull(ui("light").run { dusk(View(context)) })
    }
}
