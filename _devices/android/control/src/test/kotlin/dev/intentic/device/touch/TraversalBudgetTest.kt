package dev.intentic.device.touch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TraversalBudgetTest {
    @Test
    fun repeatedLabelsStillCountTowardTheDescentLimit() {
        val row = node { isClickable = true }.add(label("Open"), label("Open"), label("Open").add(label("nested")))
        assertEquals("Open", Elements.list(row, 1080, 2400).elements.single().label)
    }

    @Test
    fun fullTreeReadsEachChildListOnce() {
        var reads = 0
        fun counted(base: UiNode, kids: List<UiNode>) = object : UiNode by base {
            override val children: List<UiNode>
                get() {
                    reads++
                    return kids
                }
        }
        // Root + 1,666 cards with two labels each + one footer = MAX_VISITED.
        val cards = List(1_666) { index ->
            val kids = listOf("Open", "item $index").map { counted(label(it), emptyList()) }
            counted(node { isClickable = true }, kids)
        }
        val root = counted(node {}, cards + counted(label("More"), emptyList()))
        val listing = Elements.list(root, 1080, 2400)
        assertEquals(1_667, listing.total)
        assertTrue(listing.incomplete)
        assertEquals(List(250) { "Open item $it" }, listing.elements.map { it.label })
        if (System.getenv("INTENTIC_PERF_PROBE") != null) {
            println("PERF android-tree $reads ${listing.total} ${Elements.format(listing, "Files", null).hashCode()}")
        } else {
            assertEquals(5_000, reads)
        }
    }
}
