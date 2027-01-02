package dev.intentic.device.touch

/**
 * The wait for an act to show: until the screen changed and then held still. Android says that something on it changed, and
 * nothing more is asked of it. Where it says nothing, as of a video or a game, the wait is the whole of [NOTHING_MS].
 */
class Stillness(private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private val lock = Object()
    private var actedAt = now()
    private var stillAt: Long? = null
    private var mostMs = MOVING_MS

    /** What is waited for was done just now: its own time is not part of the wait. */
    fun acted() = synchronized(lock) { actedAt = now() }

    /** Something on the screen changed, and is still once nothing more is heard for [quietMs]; waited for no longer than [atMostMs]. */
    fun changed(quietMs: Long, atMostMs: Long = MOVING_MS) = synchronized(lock) {
        stillAt = maxOf(stillAt ?: 0, now() + quietMs)
        mostMs = maxOf(mostMs, atMostMs)
        lock.notifyAll()
    }

    /** How much longer to wait, in milliseconds, as far as is known now. */
    fun left(): Long = synchronized(lock) { (stillAt?.coerceIn(actedAt + LEAST_MS, actedAt + mostMs) ?: (actedAt + NOTHING_MS)) - now() }

    fun await() = synchronized(lock) {
        var left = left()
        while (left > 0) {
            lock.wait(left)
            left = left()
        }
    }

    companion object {
        /** As long as every act was waited for before 2027-01-02. */
        const val NOTHING_MS = 600L

        /** A button changes its looks at once, and the screen it opens came 185 to 526 ms after the touch on a slow phone. */
        const val LEAST_MS = 300L

        /** A screen that never holds still is shown as it is then. */
        const val MOVING_MS = 1_500L

        /** Android reports the changes of one view 100 ms apart at the least. */
        const val QUIET_MS = 120L

        /** A list that rolls on after a swipe is reported as seldom, and a busy phone is late with it: with 120 it was shown
         * still rolling, 5 of 5 times (2027-01-02). */
        const val ROLLS_MS = 250L

        /** The hardest flick a list takes, 8000 dp a second, has it roll for 2.6 s. Shown before that, what is tapped next is not
         * there any more. */
        const val ROLLING_MS = 3_000L

        /** What a window's opening or closing takes, at the speed a phone comes with; it is reported once, as it starts. */
        const val OPENS_MS = 350L
    }
}
