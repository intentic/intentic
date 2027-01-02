package dev.intentic.device.touch

import dev.intentic.device.tools.FrameMath

/** Where two fingers start and end for a pinch: so far apart on either side of a point, up and down or side by side. */
class Pinch(val upright: Boolean, val from: Int, val to: Int) {
    companion object {
        /**
         * Android takes two fingers for a pinch only once they are [least] pixels apart (27 mm), and counts from where they are
         * after moving another [slop], so that much is added to have the app see all of [scale]. Null where the screen has no room
         * for it around that point.
         */
        fun around(at: FrameMath.Point, size: FrameMath.Size, scale: Double, least: Int, slop: Int): Pinch? {
            val beside = 2 * minOf(at.x, size.width - 1 - at.x)
            val above = 2 * minOf(at.y, size.height - 1 - at.y)
            val near = least + MARGIN
            // Apart: counted from a little past the start. Together: from a little short of it.
            val far = if (scale > 1) ((near + slop) * scale).toInt() else (near / scale).toInt() + slop
            val upright = above >= beside
            return if (maxOf(above, beside) < far) null else Pinch(upright, if (scale > 1) near else far, if (scale > 1) far else near)
        }

        private const val MARGIN = 8
    }
}
