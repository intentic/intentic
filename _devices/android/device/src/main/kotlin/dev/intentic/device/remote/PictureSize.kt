package dev.intentic.device.remote

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** How large the pictures are and what they may cost. */
internal object PictureSize {
    /** Before any viewer said how large its view is. */
    val UNASKED = Box(720, 1280, 1.0)

    /** Encoders differ in how large a picture they take: the next lower one is tried where a phone's refuses. */
    val LONGEST = listOf(1920, 1600, 1280, 1024, 800)

    /**
     * The phone's screen inside a viewer's box, never larger than it is, its longer side at most [longest]. Every encoder
     * takes a multiple of eight, so of the sizes a little under what fits, the largest one of the screen's own shape is
     * taken, or the nearest to it: in any other the screen has black edges.
     */
    fun of(phone: Extent, box: Box, longest: Int): Extent {
        val scale = min(1.0, min(min(box.width.toDouble() / phone.width, box.height.toDouble() / phone.height), longest.toDouble() / max(phone.width, phone.height)))
        val widest = (phone.width * scale / STEP).toInt()
        val floor = max(1, (widest * MUCH_OF_IT).toInt())
        if (widest < floor) {
            return Extent(LEAST, LEAST)
        }
        var bestWidth = LEAST
        var bestHeight = LEAST
        var bestError = Double.MAX_VALUE
        for (across in widest downTo floor) {
            // Dividing first can break a tie in favour of a smaller picture.
            val stepsDown = across.toDouble() * phone.height / phone.width
            val rounded = stepsDown.roundToInt()
            val error = abs(stepsDown - rounded)
            val width = max(LEAST, across * STEP)
            val height = max(LEAST, rounded * STEP)
            if (error < NO_EDGE) {
                return Extent(width, height)
            }
            if (error < bestError) {
                bestError = error
                bestWidth = width
                bestHeight = height
            }
        }
        return Extent(bestWidth, bestHeight)
    }

    /** Bits a second for a picture of this size at its best: sharp text while it scrolls. */
    fun bestRate(size: Extent): Int = (size.width * size.height * 60 * BITS_A_PIXEL).toInt().coerceIn(LEAST_RATE * 2, MOST_RATE)

    private const val STEP = 8
    private const val MUCH_OF_IT = 0.9

    /** In steps: less than half a pixel. */
    private const val NO_EDGE = 0.05

    /** Fewer pixels than this are no picture. */
    private const val LEAST = 64
    private const val BITS_A_PIXEL = 0.12
    const val LEAST_RATE = 400_000
    private const val MOST_RATE = 10_000_000
}

/**
 * What the encoder aims for: the size's best, less each time a viewer's link fell behind, and back up while none does.
 */
internal class Pace(private val now: () -> Long) {
    private var best = PictureSize.LEAST_RATE
    private var changed = 0L

    var rate = best
        private set

    fun sized(size: Extent) {
        // A link that was too slow for the last size is no faster for this one.
        val share = rate.toDouble() / best
        val first = changed == 0L
        best = PictureSize.bestRate(size)
        rate = if (first) best else (best * share).toInt().coerceIn(PictureSize.LEAST_RATE, best)
        changed = now()
    }

    /** True when the encoder should be told. */
    fun fellBehind(): Boolean = moveTo((rate * 0.6).toInt())

    /** Called now and then while pictures flow. */
    fun keptUp(): Boolean = now() - changed >= STEADY_MS && moveTo((rate * 1.25).toInt())

    private fun moveTo(next: Int): Boolean {
        val to = next.coerceIn(PictureSize.LEAST_RATE, best)
        changed = now()
        return (to != rate).also { rate = to }
    }

    private companion object {
        const val STEADY_MS = 5_000L
    }
}
