package dev.intentic.app.newagent

import dev.intentic.app.web.AgentLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShortcutsTest {
    // Android hands back only the id of the conversation picked in its share sheet: it names the sandbox too.
    @Test
    fun aShareFindsItsConversation() {
        assertEquals(AgentLink("a1", "sb2", page = null, changes = false), Shortcuts.conversation(Shortcuts.idOf("a1", "sb2")))
        assertEquals(AgentLink("a1", null, page = null, changes = false), Shortcuts.conversation(Shortcuts.idOf("a1", null)))
    }

    // One pushed by a build whose ids named no sandbox opens on the sandbox already open.
    @Test
    fun anEarlierBuildsId() = assertEquals(AgentLink("a1", null, page = null, changes = false), Shortcuts.conversation("agent:a1"))

    @Test
    fun noConversation() {
        assertNull(Shortcuts.conversation(null))
        assertNull(Shortcuts.conversation("new_agent"))
        assertNull(Shortcuts.conversation("agent:sb2/"))
    }
}
