package dev.intentic.app.push

import dev.intentic.app.boardCard
import dev.intentic.app.core.Standing
import org.junit.Assert.assertEquals
import org.junit.Test

/** A waiting notification goes once the live board says its agent no longer waits (answered on the board or the web). */
class SettleTest {
    @Test
    fun onlyTheOpenSandboxsSettledAsksGo() {
        val shown = listOf(
            Settle.Shown("awaiting-req_1", "sbx", "asks", "req_1"),
            Settle.Shown("awaiting-req_2", "sbx", "answered", "req_2"),
            Settle.Shown("awaiting-req_3", "sbx", "archived", "req_3"),
            Settle.Shown("awaiting-req_4", "elsewhere", "answered", "req_4"),
            Settle.Shown("disk-low", "sbx", null, null),
        )
        val cards = listOf(
            boardCard("asks").copy(standing = Standing.Permission),
            boardCard("answered", status = "running", working = true),
        )
        assertEquals(listOf("awaiting-req_2", "awaiting-req_3"), Settle.stale(shown, "sbx", cards).map { it.tag })
    }
}
