package dev.intentic.device

import dev.intentic.device.DeviceControl.Touch
import dev.intentic.device.policy.Confirm
import dev.intentic.device.policy.Scopes
import dev.intentic.device.policy.Switch
import dev.intentic.device.tools.InstalledApp
import dev.intentic.device.ui.Abilities
import dev.intentic.device.ui.Abilities.Stand
import dev.intentic.device.ui.AppPicker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AbilitiesTest {
    private val nothing = Abilities.Here(touch = Touch.State.OFF, managed = false, seesByTouch = true, sharing = false, reads = false, folders = 0, writable = 0, debugging = false)
    private val everything = nothing.copy(touch = Touch.State.ON, reads = true, folders = 2, writable = 1, debugging = true)
    private val all = Scopes(Switch.entries.toSet(), Confirm.SENSITIVE)

    private fun stand(switch: Switch, here: Abilities.Here, scopes: Scopes = all): Stand? = Abilities.of(scopes, here).firstOrNull { it.switch == switch }?.stand

    @Test
    fun `what the sandbox switched off is off there, whatever the phone gives`() {
        val said = Abilities.of(Scopes(emptySet(), Confirm.ALWAYS), everything)
        assertEquals(setOf(Stand.OFF_THERE), said.map { it.stand }.toSet())
        assertEquals("nothing can be destructive while nothing may touch", Switch.entries.filterNot { it.forPeople } - Switch.DESTRUCTIVE, said.map { it.switch })
    }

    @Test
    fun `what people may do is said apart from the agent's, and a build that cannot touch offers them the screen alone`() {
        assertEquals(mapOf(Switch.REMOTE_VIEW to Stand.ON, Switch.REMOTE_CONTROL to Stand.ON), Abilities.ofPeople(all, everything).associate { it.switch to it.stand })
        assertEquals(mapOf(Switch.REMOTE_VIEW to Stand.ASKS), Abilities.ofPeople(all, nothing.copy(touch = null)).associate { it.switch to it.stand })
        val agentOnly = Scopes(setOf(Switch.SCREEN, Switch.CONTROL), Confirm.SENSITIVE)
        assertEquals("the agent's switches open nothing to them", setOf(Stand.OFF_THERE), Abilities.ofPeople(agentOnly, everything).map { it.stand }.toSet())
    }

    @Test
    fun `what the sandbox allows waits for the phone's own half`() {
        assertEquals(Stand.OFF_HERE, stand(Switch.CONTROL, nothing))
        assertEquals(Stand.OFF_HERE, stand(Switch.NOTIFICATIONS, nothing))
        assertEquals(Stand.OFF_HERE, stand(Switch.DEBUG, nothing))
        assertEquals(Stand.NO_FOLDER, stand(Switch.FILES, nothing))
        assertEquals("a folder to read is none to change", Stand.NO_FOLDER, stand(Switch.WRITE, nothing.copy(folders = 1)))
        assertEquals(Stand.STARTING, stand(Switch.CONTROL, nothing.copy(touch = Touch.State.STARTING)))
    }

    @Test
    fun `with both halves everything is on but what always asks`() {
        val said = Abilities.of(all, everything).associate { it.switch to it.stand }
        assertEquals(Stand.ASKS, said[Switch.APPS])
        assertEquals(setOf(Stand.ON), (said - Switch.APPS).values.toSet())
        assertEquals("a manager answers for the phone, so its agent opens things itself", Stand.ON, stand(Switch.APPS, everything.copy(managed = true)))
    }

    @Test
    fun `the screen is asked for unless the touch service sees it`() {
        assertEquals(Stand.ASKS, stand(Switch.SCREEN, nothing))
        assertEquals(Stand.ASKS, stand(Switch.SCREEN, everything.copy(seesByTouch = false)))
        assertEquals(Stand.SHARING, stand(Switch.SCREEN, nothing.copy(sharing = true)))
    }

    @Test
    fun `a build that cannot touch has only the clipboard under that switch, and nothing destructive`() {
        val store = nothing.copy(touch = null)
        assertEquals(Stand.ON, stand(Switch.CONTROL, store))
        assertNull(stand(Switch.DESTRUCTIVE, store))
    }

    @Test
    fun `where apps cannot be debugged nothing is said of it`() {
        assertNull(stand(Switch.DEBUG, everything.copy(debugging = null)))
    }

    @Test
    fun `an app is found by any part of its name, those that start with it first`() {
        val apps = listOf("Calculator", "Google Maps", "Maps").map { InstalledApp(it.lowercase(), it) }
        fun found(typed: String) = AppPicker.matching(apps, typed).map { it.label }
        assertEquals(listOf("Maps", "Google Maps"), found(" map"))
        assertEquals(apps.map { it.label }, found(""))
        assertEquals(emptyList<String>(), found("chess"))
    }
}
