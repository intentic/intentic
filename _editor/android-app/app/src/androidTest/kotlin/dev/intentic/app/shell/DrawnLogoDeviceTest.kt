package dev.intentic.app.shell

import android.graphics.Bitmap
import android.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** An uploaded SVG logo is drawn as the web's `<img>` shows it. */
@RunWith(AndroidJUnit4::class)
class DrawnLogoDeviceTest {
    private fun Bitmap.at(x: Float, y: Float) = getPixel((x * width).toInt(), (y * height).toInt())

    @Test
    fun coloursFromItsStylesFollowTheLook() {
        val svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
            <!-- Two halves, the right one's rule after the look's own. -->
            <style>.lit { fill: #ffab63; } @media (prefers-color-scheme: light) { .lit { fill: #f2802f; } } .shade { fill: #ea6a1c; }</style>
            <path class="lit" d="M0 0H16V24H0Z"/><path class="shade" d="M16 0H32V24H16Z"/>
        </svg>"""
        val night = requireNotNull(drawnLogo(svg, 90, night = true))
        assertEquals(Color.parseColor("#ffab63"), night.at(0.25f, 0.5f))
        assertEquals(Color.parseColor("#ea6a1c"), night.at(0.75f, 0.5f))
        assertEquals(Color.TRANSPARENT, night.at(0.5f, 0.9f))
        assertEquals(Color.parseColor("#f2802f"), requireNotNull(drawnLogo(svg, 90, night = false)).at(0.25f, 0.5f))
    }

    @Test
    fun keepsItsProportionsWhateverSaysThem() {
        val wide = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="red"/></svg>"""
        // Its size in the file's own units and no viewBox: scaled whole, not cut to its first pixels.
        val sized = """<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="red"/></svg>"""
        for (svg in listOf(wide, sized)) {
            val drawn = requireNotNull(drawnLogo(svg, 90, night = true))
            assertEquals(90 to 45, drawn.width to drawn.height)
            assertEquals(Color.RED, drawn.at(0.98f, 0.95f))
        }
    }

    @Test
    fun whatCannotBeDrawnIsNoPicture() {
        assertNull(drawnLogo("<svg", 90, night = true))
        assertNull(drawnLogo("""<!DOCTYPE svg [<!ENTITY a "ha"><!ENTITY b "&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg"><title>&b;</title></svg>""", 90, night = true))
        // A file with nothing to say of its size is a square.
        assertNotNull(drawnLogo("""<svg xmlns="http://www.w3.org/2000/svg"/>""", 90, night = true))
    }
}
