package dev.intentic.app.device

import dev.intentic.device.DeviceControl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.fail
import org.junit.Test

/** The store build carries nothing Google Play forbids: not switched off, but not there. */
class PlayDistributionTest {
    @Test
    fun `the store build says it is one and adds nothing to the phone's side`() {
        assertEquals("play", Distribution.BUILD)
        assertSame(DeviceControl.None, Distribution.control)
        assertNull(Distribution.updateManifest)
    }

    @Test
    fun `not a class of the touch service, the rules or the updater is in it`() {
        for (name in listOf("PhoneControl", "touch.TouchService", "rules.ListenService", "rules.OwnerReceiver", "rules.RulesKeeper", "update.DirectUpdater")) {
            try {
                Class.forName("dev.intentic.device.$name")
                fail("$name is in the store build")
            } catch (absent: ClassNotFoundException) {
                // As it should be.
            }
        }
    }
}
