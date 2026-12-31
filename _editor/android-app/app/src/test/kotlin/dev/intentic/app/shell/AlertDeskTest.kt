package dev.intentic.app.shell

import dev.intentic.app.core.AlertRow
import dev.intentic.app.core.AlertStands
import dev.intentic.app.web.PlaceLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which alert the strip over a screen shows, how its time is counted, and which ones ring. */
class AlertDeskTest {
    private val now = 1_765_700_000_000L

    private fun row(id: String, stands: AlertStands = AlertStands.Open, raised: Long = now, minutes: Int = 15) =
        AlertRow(id = id, stands = stands, title = "Lin", says = "Which editor?", agent = "cnv_1", raisedAt = raised.toDouble(), expiresAt = (raised + minutes * 60_000L).toDouble())

    @Test
    fun whatWaitsStandsInFrontThenWhatDidNotGoOutThenWhatWasMissed() {
        val missed = listOf(row("m1", AlertStands.Missed), row("m2", AlertStands.Missed))
        val failed = row("f", AlertStands.Failed)
        assertEquals("a", AlertDesk.front(listOf(row("a"), row("b"), failed) + missed)?.row?.id)
        assertEquals("f", AlertDesk.front(listOf(failed) + missed)?.row?.id)
        assertEquals(2, AlertDesk.front(missed)?.missed)
        assertNull(AlertDesk.front(emptyList()))
    }

    @Test
    fun itsTimeIsLateInItsLastFifth() {
        val row = row("a")
        assertEquals(AlertClock(leftMs = 15 * 60_000L, part = 1f, late = false), AlertClock.of(row, now))
        assertFalse(AlertClock.of(row, now + 11 * 60_000L).late)
        assertTrue(AlertClock.of(row, now + 12 * 60_000L).late)
        assertEquals(0L, AlertClock.of(row, now + 20 * 60_000L).leftMs)
    }

    @Test
    fun onlyAFreshOneNotMetBeforeRings() {
        val rows = listOf(row("new"), row("met"), row("old", raised = now - 61_000), row("over", AlertStands.Missed))
        assertEquals(listOf("new"), AlertDesk.news(rows, setOf("met"), now).map { it.id })
    }

    @Test
    fun itsPageIsTheConversationAsTheWebDrawsIt() {
        assertEquals("/agents/cnv_1?view=whole", AlertDesk.page("cnv_1"))
        // It rides in a notification's press, which reads the path again.
        assertEquals("/agents/cnv_1?view=whole", PlaceLink.pathOf(AlertDesk.page("cnv_1")))
        assertEquals("/workspace", PlaceLink.pathOf(AlertDesk.page(null)))
    }
}
