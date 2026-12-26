package dev.intentic.app.shell

import kotlin.math.min

/**
 * What stands along the foot of the root screens, in px across the room there is: the tabs' pill [tabs] wide once open,
 * and the line a new agent is asked for in, [line] wide once open. Where both do not fit, the row [folds]: one of them is
 * open at a time and the other a circle at its own end of the row.
 */
internal data class FootRow(val width: Int, val tabs: Int, val line: Int, val folds: Boolean)

/**
 * The row in [room]: the tabs as wide as they are [wanted], a [gap], and the line, at least [least] and at most [most]
 * wide beside them. Too narrow for that it folds, and whichever is open has the room past the other's circle, [side]
 * across, the tabs up to [most] of it. With no line to show ([asks]) the tabs have the row.
 */
internal fun footRow(room: Int, wanted: Int, side: Int, gap: Int, least: Int, most: Int, asks: Boolean): FootRow {
    if (!asks) return min(room, wanted).let { FootRow(width = it, tabs = it, line = 0, folds = false) }
    if (wanted + gap + least <= room) {
        val line = min(room - wanted - gap, most)
        return FootRow(width = wanted + gap + line, tabs = wanted, line = line, folds = false)
    }
    val open = room - gap - side
    return FootRow(width = room, tabs = min(open, most), line = open, folds = true)
}
