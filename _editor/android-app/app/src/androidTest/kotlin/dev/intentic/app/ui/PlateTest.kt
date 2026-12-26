package dev.intentic.app.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Test
import org.junit.runner.RunWith

/** The raised faces, on a view that has no size yet. */
@RunWith(AndroidJUnit4::class)
class PlateTest {
    /** What Android does to every view of a screen laid out from the right, before it measures it. */
    @Test
    fun aPlateTurnedToTheRightBeforeItHasASizeDrawsNothing() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val ui = Ui(InstrumentationRegistry.getInstrumentation().targetContext)
            for (face in listOf(ui.raisedFace(radius = 14f), ui.composerFace(), ui.sheetFace(), ui.press(ui.raisedFace(radius = 14f), 14f, insetY = 4))) {
                face.layoutDirection = LayoutDirection.RTL
                face.setBounds(0, 4, 0, -4)
                face.draw(Canvas(Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888)))
            }
        }
    }
}
