package dev.intentic.device

import dev.intentic.device.tools.Registry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ControlRegistryTest {
    @Test
    fun `the direct build lists the common tools and then ui_elements, ui_act and device`() {
        val phone = FakePhone()
        val listed = Registry.tools(phone.deps, PhoneControl.tools(phone.deps)).map { it.name }
        assertEquals(
            listOf(
                "describe", "screenshot", "open", "apps", "ask_access", "list_dir", "read_file", "write_file", "trash_file", "clipboard", "notifications",
                "ui_elements", "ui_act", "device",
            ),
            listed,
        )
    }

    @Test
    fun `on a watch the folder and notification tools are not listed, since Wear OS has nothing to grant them with`() {
        val watch = FakePhone()
        val listed = Registry.tools(watch.deps, PhoneControl.tools(watch.deps), watch = true).map { it.name }
        assertEquals(listOf("describe", "screenshot", "open", "apps", "ask_access", "clipboard", "ui_elements", "ui_act", "device"), listed)
    }

    @Test
    fun `the direct build holds a phone to rules, and a watch to none`() {
        assertNotNull(PhoneControl.rules(watch = false))
        assertNull(PhoneControl.rules(watch = true))
    }

    @Test
    fun `the direct build reports the touch feature, no bound service until the person switches it on, and an updater`() {
        assertEquals(listOf("touch"), PhoneControl.features)
        assertFalse(PhoneControl.accessibilityBound())
        assertNotNull(PhoneControl.updates)
        assertTrue(PhoneControl.updates!!.status().isNotEmpty())
    }
}
