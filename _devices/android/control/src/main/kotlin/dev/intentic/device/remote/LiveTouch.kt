package dev.intentic.device.remote

import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sign

/** A point on the phone's screen. */
data class Dot(val x: Int, val y: Int)

/** One stretch of a finger's path: [first] puts it down, [last] lifts it at the end, and between two it stays down. */
data class Stretch(val from: Dot, val to: Dot, val ms: Long, val first: Boolean, val last: Boolean)

/** Puts one stretch on the screen and says when it was drawn, or that Android ended the gesture. */
fun interface Strokes {
    fun draw(stretch: Stretch, done: (finished: Boolean) -> Unit)
}

/** Runs something on the hands' own thread a little later; the answer forgets it. */
fun interface Later {
    fun run(ms: Long, task: () -> Unit): () -> Unit
}

/**
 * A finger that follows somebody else's pointer as it moves, rather than after it: Android takes a gesture in stretches, each
 * drawn before the next, so what the pointer did meanwhile becomes the next one. A wheel is the same finger, put down where
 * the pointer is, dragged by what was scrolled and held still before it lifts, so nothing flies on after the hand stopped.
 *
 * Everything here runs on one thread, which [Strokes] answers on as well.
 */
class LiveTouch(private val strokes: Strokes, private val later: Later, private val now: () -> Long, private val screen: () -> Extent, private val slop: Int) {
    private sealed interface Step {
        val to: Dot

        class Down(override val to: Dot) : Step

        class Move(override val to: Dot, /** Drawn however soon the next one comes. */ val apart: Boolean = false) : Step

        class Up(override val to: Dot, val still: Boolean) : Step
    }

    private val steps = ArrayDeque<Step>()

    /** Where the finger is on the screen, while it is down. */
    private var at: Dot? = null

    /** Where what is being drawn, or was drawn last, leaves it; null once that lifts it. */
    private var bound: Dot? = null

    /** When it last moved, while it is down. */
    private var movedAt: Long? = null
    private var drawing = false
    private var gesture = 0
    private var wheel: Wheel? = null

    /** A finger scrolling for a wheel, and where it would be if the screen had no edges. */
    private class Wheel(var x: Double, var y: Double) {
        var moved = false
        var forget: () -> Unit = {}
    }

    fun finger(press: Press, x: Int, y: Int) {
        val dot = inside(x, y)
        when (press) {
            Press.DOWN -> {
                endWheel()
                add(Step.Down(dot))
            }
            Press.MOVE -> if (wheel == null) add(Step.Move(dot))
            Press.UP -> if (wheel == null) add(Step.Up(dot, still = false))
        }
    }

    fun scroll(x: Int, y: Int, dx: Double, dy: Double) {
        if (wheel == null && (at != null || steps.isNotEmpty())) {
            // The button is down, or just going up: that finger is the pointer's.
            return
        }
        val size = screen()
        var leftX = dx.coerceIn(-size.width.toDouble(), size.width.toDouble())
        var leftY = dy.coerceIn(-size.height.toDouble(), size.height.toDouble())
        while (true) {
            val held = wheel ?: putWheel(x, y, leftX, leftY, size)
            if (!held.moved) {
                held.moved = true
                held.x -= slack(leftX, leftY)
                held.y -= slack(leftY, leftX)
                add(Step.Move(reached(held, size), apart = true))
            }
            held.x -= leftX
            held.y -= leftY
            val reached = reached(held, size)
            add(Step.Move(reached))
            held.forget()
            leftX = reached.x - held.x
            leftY = reached.y - held.y
            if (abs(leftX) < 1 && abs(leftY) < 1) {
                held.forget = later.run(REST_MS) { if (wheel === held) endWheel() }
                return
            }
            // Out of room: the finger lifts at the edge and is put down again for what is still to scroll.
            endWheel(size)
        }
    }

    // Where the pointer is, or as near to it as leaves the finger room to go the way it is about to.
    private fun putWheel(x: Int, y: Int, dx: Double, dy: Double, size: Extent): Wheel {
        fun start(at: Int, length: Int, by: Double): Double {
            val edge = length / EDGE
            val room = length / 4
            return at.coerceIn(if (by > 0) edge + room else edge, if (by < 0) length - edge - room else length - edge).toDouble()
        }
        return Wheel(start(x, size.width, dx), start(y, size.height, dy)).also {
            wheel = it
            add(Step.Down(reached(it, size)))
        }
    }

    /** Lifts whatever is down. */
    fun release() {
        endWheel()
        val last = steps.lastOrNull()
        val where = if (last == null) bound else last.to
        if (where != null && last !is Step.Up) {
            add(Step.Up(where, still = false))
        }
    }

    // A finger moves this far before Android calls it a drag, and the move that gets it there scrolls nothing, however long.
    private fun slack(along: Double, across: Double): Double = if (abs(along) >= abs(across)) sign(along) * slop else 0.0

    private fun endWheel(size: Extent? = null) {
        val held = wheel ?: return
        wheel = null
        held.forget()
        add(Step.Up(reached(held, size ?: screen()), still = true))
    }

    private fun add(step: Step) {
        // Only where the pointer got to counts while a stretch is being drawn.
        if (step is Step.Move && (steps.lastOrNull() as? Step.Move)?.apart == false) {
            steps.removeLast()
        }
        steps.addLast(step)
        next()
    }

    private fun next() {
        while (!drawing) {
            val step = steps.removeFirstOrNull() ?: return
            val from = at
            when (step) {
                is Step.Down -> draw(Stretch(step.to, step.to, TOUCH_MS, first = true, last = false))
                // Android ended the gesture, or never began it: the rest of it is not a new one.
                is Step.Move -> if (from != null && from != step.to) draw(Stretch(from, step.to, MOVE_MS, first = false, last = false))
                is Step.Up -> if (from != null) lift(from, step)
            }
        }
    }

    /**
     * Before 13, Android throws what a finger dragged however long it was then held still, going by its last moves alone. A
     * hand trembles, so one that did stop says so: it moves by a pixel after the pause, and that is all Android goes by.
     */
    private fun lift(from: Dot, up: Step.Up) {
        val pause = movedAt?.let { STILL_MS - (now() - it) }
        if (pause == null || from != up.to || (pause > 0 && !up.still)) {
            draw(Stretch(from, up.to, TOUCH_MS, first = false, last = true))
        } else if (pause <= 0) {
            draw(Stretch(from, Dot(from.x, if (from.y < screen().height / 2) from.y + 1 else from.y - 1), TOUCH_MS, first = false, last = true))
        } else {
            drawing = true
            later.run(pause) {
                drawing = false
                lift(from, up)
            }
        }
    }

    private fun draw(stretch: Stretch) {
        drawing = true
        bound = if (stretch.last) null else stretch.to
        gesture += 1
        val mine = gesture
        strokes.draw(stretch) { finished ->
            if (mine == gesture && drawing) {
                drawing = false
                at = if (finished && !stretch.last) stretch.to else null
                bound = at
                movedAt = if (at == null || stretch.first) null else now()
                next()
            }
        }
    }

    private fun inside(x: Int, y: Int): Dot = screen().let { Dot(x.coerceIn(0, it.width - 1), y.coerceIn(0, it.height - 1)) }

    // A finger at an edge is Android's own gesture (back, home, the shade), not a scroll.
    private fun reached(wheel: Wheel, size: Extent): Dot =
        Dot(wheel.x.roundToInt().coerceIn(size.width / EDGE, size.width - size.width / EDGE), wheel.y.roundToInt().coerceIn(size.height / EDGE, size.height - size.height / EDGE))

    private companion object {
        const val TOUCH_MS = 1L
        const val MOVE_MS = 12L

        /** Longer than Android waits before it calls a finger still, which is 40 ms. */
        const val STILL_MS = 50L
        const val REST_MS = 120L
        const val EDGE = 10
    }
}
