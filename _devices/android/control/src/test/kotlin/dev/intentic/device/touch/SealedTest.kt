package dev.intentic.device.touch

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import dev.intentic.device.platform.Sealed
import dev.intentic.device.store.AllowedApp
import dev.intentic.device.store.AppMode
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What an agent gets of a screen that shows a recovery key: nothing of the key, by any of the touch service's ways of looking.
 * The app's own side, that the key's views are sealed and TalkBack still hears them, is the chat app's SealedKeyTest.
 */
class SealedTest {
    private val groups = listOf("HBJUF", "RFKVR", "DICBN", "IJLJJ", "VIEEK")

    @After
    fun nothingUp() {
        Sealed.gone(this)
    }

    // The key's screen as its views make it: a sealed column of five rows, each a number and five letters, between words
    // that are not sealed, and a press whose own name is the key's (as a careless parent's derived label would be).
    private fun keyScreen(): FakeNode {
        val rows = groups.mapIndexed { index, letters ->
            node { contentDescription = "Group ${index + 1}: ${letters.toList().joinToString(" ")}" }.add(label("${index + 1}"), label(letters))
        }
        val sealed = node { isSealed = true }.add(*rows.toTypedArray())
        val press = node { isClickable = true; className = "android.widget.LinearLayout" }.add(node { isSealed = true; text = groups.joinToString("") })
        return screenOf(label("Recovery key of ROG Strix G731GV"), sealed, button("Keep on this phone"), press)
    }

    private fun shown(listing: Listing): String = Elements.format(listing, "intentic", null)

    @Test
    fun `no letter of a sealed key is listed, by its own text, its description or a press named by it`() {
        val listing = Elements.list(keyScreen(), 1080, 2400)
        val text = shown(listing)
        for (group in groups) {
            assertFalse(text, text.contains(group))
            assertFalse(text, text.contains(group.toList().joinToString(" ")))
        }
        assertTrue(text, text.contains("Recovery key of ROG Strix G731GV"))
        assertTrue(text, text.contains("[e2] button \"Keep on this phone\""))
        // The press is still there to see, with nothing for a name.
        assertEquals(listOf("Recovery key of ROG Strix G731GV", "Keep on this phone", ""), listing.elements.map { it.label })
    }

    @Test
    fun `a sealed screen root lists nothing`() {
        val listing = Elements.list(keyScreen().also { it.isSealed = true }, 1080, 2400)
        assertTrue(listing.elements.isEmpty())
    }

    @Test
    fun `ui_elements reads the screen around the key and not the key`() {
        val rig = TouchRig()
        rig.port.tree = keyScreen()
        val said = rig.text(rig.call("ui_elements"))
        assertTrue(said, said.contains("Keep on this phone"))
        groups.forEach { assertFalse(said, said.contains(it)) }
    }

    @Test
    fun `nothing of this app is read while it shows a key, even where the person allowed reading it`() {
        val list = mapOf("dev.intentic.app" to AllowedApp("dev.intentic.app", "intentic", AppMode.READ, false), "com.notes" to AllowedApp("com.notes", "Notes", AppMode.READ, false))
        val policy = AppPolicy({ "dev.intentic.app" }, { emptySet() }, { list[it] }, { false }, sealed = { Sealed.onScreen })
        assertTrue(policy.check("dev.intentic.app", "intentic", AppMode.READ) is Access.Granted)
        Sealed.shown(this)
        val refused = policy.check("dev.intentic.app", "intentic", AppMode.READ)
        assertTrue(refused is Access.Refused && refused.message.contains("recovery key"))
        // Another app is read as before; one the person did not allow is refused for that, saying nothing of a key.
        assertTrue(policy.check("com.notes", "Notes", AppMode.READ) is Access.Granted)
        assertFalse((policy.check("com.bank", "Bank", AppMode.READ) as Access.Refused).message.contains("recovery key"))
        Sealed.gone(this)
        assertTrue(policy.check("dev.intentic.app", "intentic", AppMode.READ) is Access.Granted)
    }

    @Test
    fun `no screenshot is taken while a key is on screen, for the agent or for a person watching`() {
        val service = object : AccessibilityService() {
            override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit

            override fun onInterrupt() = Unit
        }
        Sealed.shown(this)
        val outcome = ServiceScreenshots.take(service, spacing = 0)
        assertNull(outcome.taken)
        assertEquals(ServiceScreenshots.SEALED, outcome.code)
    }

    @Test
    fun `a key is on screen from shown to gone, whichever screen says it`() {
        val other = Any()
        assertFalse(Sealed.onScreen)
        Sealed.shown(this)
        Sealed.shown(other)
        Sealed.gone(other)
        assertTrue(Sealed.onScreen)
        Sealed.gone(this)
        assertFalse(Sealed.onScreen)
    }
}
