package dev.intentic.app

import android.app.Activity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inspector.WindowInspector
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.core.graphics.createBitmap
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.shell.SandboxPin
import dev.intentic.app.state.AppState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Exercise the real shortcut intent without asking the launcher to add anything to the tester's phone. */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29) // WindowInspector
class SandboxPinDeviceTest {
    private fun topWindow() = inSight(WindowInspector.getGlobalWindowViews().last())

    @Test
    fun theSwitcherOffersPinningByNameOnlyOnFinishedSandboxes() {
        assumeTrue(SandboxPin.supported(context))
        ActivityScenario.launch<Activity>(preview("PreviewBoard")).use {
            settle()
            val board = front()
            onMain { board.shown<View> { it.contentDescription?.startsWith("acme-shop,") == true }.performClick() }
            settle(500)
            onMain {
                val tiles = topWindow()
                val tile = tiles.first { it.contentDescription?.startsWith("website,") == true }
                assertFalse(tiles.first { it.contentDescription?.startsWith("side-project,") == true }.isLongClickable)
                val action = tile.createAccessibilityNodeInfo().actionList.single { it.id == AccessibilityNodeInfo.ACTION_LONG_CLICK }
                assertEquals(context.getString(R.string.shell_mobile_menu_pin_sandbox), action.label)
                assertTrue(tile.performAccessibilityAction(action.id, null))
            }
            settle(500)
            onMain {
                val dialog = topWindow()
                val field = dialog.filterIsInstance<EditText>().single()
                val next = dialog.filterIsInstance<Button>().first { it.text == context.getString(R.string.ui_action_next) }
                assertEquals("website", field.text.toString())
                assertTrue(next.isEnabled)
                field.setText("   ")
                assertFalse(next.isEnabled)
                field.setText("Site")
                assertTrue(next.isEnabled)
                dialog.filterIsInstance<Button>().first { it.text == context.getString(R.string.ui_action_cancel) }.performClick()
                assertEquals("demo", AppState.snapshot.open)
            }
        }
    }

    @Test
    fun anAliasSwitchesOnceAndADeletedPinLeavesTheOpenSandboxAlone() {
        ActivityScenario.launch<Activity>(preview("PreviewBoard")).use {
            settle()
            val board = front()
            val icon = createBitmap(48, 48)
            val shortcut = SandboxPin.shortcut(context, "sb2", "Site", icon)
            assertEquals("Site", shortcut.shortLabel)
            val previous = Calls.preview
            val opened = mutableListOf<String>()
            Calls.preview = { request ->
                if (request is Request.OpenSandbox) opened.add(request.content.sandbox)
                previous?.invoke(request)
            }
            try {
                onMain { board.shown<View> { it.contentDescription?.startsWith("acme-shop,") == true }.performClick() }
                settle(500)
                onMain { board.startActivity(checkNotNull(shortcut.intent)) }
                settle()
                onMain {
                    assertEquals("sb2", AppState.snapshot.open)
                    assertTrue("The switcher should close when a pin opens", board.hasWindowFocus())
                    assertTrue(board.shown<TextView> { it.text == "website" }.isShown)
                    val gone = SandboxPin.shortcut(context, "deleted", "website", icon)
                    board.startActivity(checkNotNull(gone.intent))
                }
                settle(500)
                onMain {
                    assertTrue(topWindow().filterIsInstance<TextView>().any { it.text == context.getString(R.string.shell_mobile_menu_sandbox_unavailable) })
                    assertEquals("sb2", AppState.snapshot.open)
                    assertEquals(listOf("sb2"), opened)
                    topWindow().filterIsInstance<Button>().first { it.id == android.R.id.button1 }.performClick()
                }
            } finally {
                Calls.preview = previous
            }
        }
    }
}
