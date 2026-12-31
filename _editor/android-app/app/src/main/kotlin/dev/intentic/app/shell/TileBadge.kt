package dev.intentic.app.shell

import androidx.annotation.ColorRes
import dev.intentic.app.R

/**
 * What a dock tile wears at its glyph's upper right: how many, or a [glyph] for what has no size, on its [tone]'s plate
 * unless the drawing is a plate itself ([bare]). [says] is what it is of, in the page's words.
 */
internal data class TileBadge(val count: Int = 0, val tone: String? = null, val glyph: Section.Glyph? = null, val bare: Boolean = false, val says: String? = null) {
    /** Whether something there waits for the reader: what only goes on, or is only not sent yet, does not. */
    val owed: Boolean get() = if (count > 0) tone != NEUTRAL else glyph != null && tone in WAITS

    @get:ColorRes
    val plate: Int
        get() = when (tone) {
            NEUTRAL -> R.color.neutral_plate
            WARNING -> R.color.warning_plate
            DANGER -> R.color.danger_plate
            else -> R.color.badge
        }

    @get:ColorRes
    val ink: Int get() = if (tone == NEUTRAL) R.color.content else if (tone in WAITS) R.color.plate_content else R.color.badge_content

    companion object {
        const val NEUTRAL = "neutral"
        const val WARNING = "warning"
        const val DANGER = "danger"
        private val WAITS = setOf(WARNING, DANGER)

        fun of(tile: PageShell.Tile?): TileBadge = if (tile == null) TileBadge() else TileBadge(tile.count, tile.tone, tile.glyph, tile.bare, tile.says)

        /** The one badge of a tile that stands for several: what waits behind it added up, as bad as the worst of it. */
        fun together(parts: List<TileBadge>): TileBadge {
            val waiting = parts.filter { it.count > 0 && it.owed }
            val tone = listOf(DANGER, WARNING).firstOrNull { tone -> waiting.any { it.tone == tone } }
            return TileBadge(waiting.sumOf(TileBadge::count), tone)
        }
    }
}
