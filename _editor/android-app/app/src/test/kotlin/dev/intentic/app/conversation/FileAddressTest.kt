package dev.intentic.app.conversation

import org.junit.Assert.assertEquals
import org.junit.Test

/** A link to a file opens it at its line, in the copy of the files its chat works in. */
class FileAddressTest {
    @Test
    fun `a file opens at its line, in its chat's copy`() {
        assertEquals("/workspace/docs/my%20notes.md", fileAddress("docs/my notes.md", null))
        assertEquals("/workspace/src/a.ts#L12", fileAddress("src/a.ts:12", null))
        assertEquals("/workspace/src/a.ts?agent=cnv_1#L12", fileAddress("src/a.ts:12:3", "cnv_1"))
        assertEquals("/workspace/.intentic/records/artifacts/r.html?agent=cnv_1", fileAddress("/.intentic/records/artifacts/r.html", "cnv_1"))
    }
}
