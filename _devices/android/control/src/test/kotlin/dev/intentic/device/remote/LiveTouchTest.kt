package dev.intentic.device.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveTouchTest {
    /** Android, drawing one stretch at a time and answering when a test says it finished. */
    private class Screen : Strokes {
        val drawn = mutableListOf<Stretch>()
        private var done: ((Boolean) -> Unit)? = null
        override fun draw(stretch: Stretch, done: (finished: Boolean) -> Unit) {
            check(this.done == null) { "one at a time" }
            drawn += stretch
            this.done = done
        }
        fun finish(finished: Boolean = true) {
            val answer = done ?: return
            done = null
            answer(finished)
        }
        fun settle() {
            while (done != null) finish()
        }
    }

    private val screen = Screen()
    private var clock = 0L
    private val timers = mutableListOf<Pair<Long, () -> Unit>>()
    private val touch = LiveTouch(
        screen,
        later = { ms, task ->
            val timer = clock + ms to task
            timers += timer
            return@LiveTouch { timers -= timer }
        },
        now = { clock },
        screen = { Extent(1000, 2000) },
        slop = 20,
    )

    /** [ms] go by, with Android drawing whatever it is given. */
    private fun pass(ms: Long) {
        val until = clock + ms
        screen.settle()
        while (true) {
            val due = timers.filter { it.first <= until }.minByOrNull { it.first } ?: break
            timers -= due
            clock = due.first
            due.second()
            screen.settle()
        }
        clock = until
    }

    @Test
    fun `a drag is one finger that stays down, following where the pointer got to`() {
        touch.finger(Press.DOWN, 100, 100)
        touch.finger(Press.MOVE, 110, 100)
        touch.finger(Press.MOVE, 150, 120)
        assertEquals("nothing overtakes what is being drawn", 1, screen.drawn.size)
        screen.finish()
        touch.finger(Press.MOVE, 200, 200)
        touch.finger(Press.UP, 200, 210)
        screen.settle()
        val path = screen.drawn
        assertEquals(listOf(Dot(100, 100), Dot(150, 120), Dot(200, 200), Dot(200, 210)), path.map { it.to })
        assertEquals("each starts where the last one ended", path.dropLast(1).map { it.to }, path.drop(1).map { it.from })
        assertEquals(listOf(true, false, false, false), path.map { it.first })
        assertEquals(listOf(false, false, false, true), path.map { it.last })
    }

    @Test
    fun `a finger on the phone itself ends the drag, and the next press starts a new one`() {
        touch.finger(Press.DOWN, 100, 100)
        screen.finish()
        touch.finger(Press.MOVE, 150, 100)
        screen.finish(finished = false)
        touch.finger(Press.MOVE, 180, 100)
        touch.finger(Press.UP, 180, 100)
        assertEquals("the rest of it is dropped", 2, screen.drawn.size)
        touch.finger(Press.DOWN, 300, 300)
        assertTrue(screen.drawn.last().first)
    }

    @Test
    fun `a hand that stopped before it let go throws nothing, and one still moving does`() {
        fun drag(pause: Long): Stretch {
            touch.finger(Press.DOWN, 100, 500)
            screen.settle()
            touch.finger(Press.MOVE, 100, 300)
            pass(pause)
            touch.finger(Press.UP, 100, 300)
            screen.settle()
            return screen.drawn.last()
        }
        assertEquals("told by a pixel after the pause", Dot(100, 301), drag(pause = 300).to)
        assertEquals(Dot(100, 300), drag(pause = 10).to)
    }

    @Test
    fun `a long press stays where it is`() {
        touch.finger(Press.DOWN, 100, 500)
        pass(800)
        touch.finger(Press.UP, 100, 500)
        screen.settle()
        assertEquals(listOf(Dot(100, 500), Dot(100, 500)), screen.drawn.map { it.to })
    }

    @Test
    fun `a wheel drags the content by what was scrolled, and lifts only once it held still`() {
        touch.scroll(500, 1000, 0.0, 100.0)
        screen.settle()
        touch.scroll(500, 1000, 0.0, 50.0)
        screen.settle()
        assertEquals("the slack that Android swallows by itself, then the notches", listOf(Dot(500, 1000), Dot(500, 980), Dot(500, 880), Dot(500, 830)), screen.drawn.map { it.to })
        assertTrue("still down between two notches", screen.drawn.none { it.last })
        pass(200)
        assertEquals("one pixel after the pause, so nothing flies on", Stretch(Dot(500, 830), Dot(500, 831), 1, first = false, last = true), screen.drawn.last())
    }

    @Test
    fun `a wheel at the top of the screen still finds room, and a long scroll takes several goes`() {
        touch.scroll(500, 5, 0.0, 1500.0)
        pass(1_000)
        val scrolled = screen.drawn.filter { !it.first && !it.last }.sumOf { it.from.y - it.to.y }
        val goes = screen.drawn.count { it.first }
        assertTrue("$goes goes", goes > 1)
        assertEquals("all of it, and the slack of each go", 1500 + goes * 20, scrolled)
        assertTrue("never at an edge", screen.drawn.all { it.to.y in 200..1800 && it.to.x in 100..900 })
    }

    @Test
    fun `a press ends a scroll, and a scroll during a press is not one`() {
        touch.scroll(500, 1000, 0.0, 40.0)
        touch.finger(Press.DOWN, 300, 300)
        pass(100)
        assertEquals(listOf(true, false, false, false, true), screen.drawn.map { it.first })
        touch.scroll(500, 1000, 0.0, 40.0)
        screen.settle()
        assertEquals(5, screen.drawn.size)
    }

    @Test
    fun `letting go lifts whatever is down, once`() {
        touch.finger(Press.DOWN, 100, 100)
        screen.finish()
        touch.finger(Press.MOVE, 150, 100)
        touch.release()
        touch.release()
        screen.settle()
        touch.release()
        assertEquals(1, screen.drawn.count { it.last })
        assertEquals(Dot(150, 100), screen.drawn.last().to)
    }
}
