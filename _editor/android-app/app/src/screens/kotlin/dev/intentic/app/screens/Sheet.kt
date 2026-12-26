package dev.intentic.app.screens

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import androidx.core.graphics.createBitmap
import kotlin.math.min
import kotlin.math.roundToInt

/** One scene in one look. [picture] is missing only when even a failed scene's screen could not be drawn. */
class Shot(val look: Look, val picture: Bitmap?, val ms: Long, val notes: List<String>, val failed: Boolean)

// As large as a model still sees pixel for pixel; a larger picture is shrunk before it is looked at.
private const val LONGEST = 1_560f

// No more than this of a screen's own dp, past which a sheet only grows.
private const val CLOSEST = 1.6f
private const val GAP = 24
private const val LABEL = 34
private const val TITLE = 44
private const val LABEL_SIZE = 20f
private const val TITLE_SIZE = 24f

/** The shots of one scene side by side, each named by its look: the upright ones in a row, and the sideways ones below. */
fun sheetOf(title: String, shots: List<Shot>): Bitmap {
    val rows = shots.partition { it.look.height >= it.look.width }.toList().filter { it.isNotEmpty() }
    // The scale at which the widest row and the whole height both fit.
    val across = rows.minOf { row -> (LONGEST - GAP * (row.size + 1)) / row.sumOf { it.look.width } }
    val down = (LONGEST - TITLE - rows.size * (LABEL + GAP)) / rows.sumOf { row -> row.maxOf { it.look.height } }
    val scale = min(CLOSEST, min(across, down))
    fun Int.scaled() = (this * scale).roundToInt()

    val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(20, 20, 20) }
    val heading = Paint(text).apply { typeface = Typeface.DEFAULT_BOLD; textSize = TITLE_SIZE }
    val width = maxOf(rows.maxOf { row -> row.sumOf { it.look.width.scaled() } + GAP * (row.size + 1) }, heading.measureText(title).toInt() + 2 * GAP)
    val height = TITLE + rows.sumOf { row -> LABEL + row.maxOf { it.look.height.scaled() } + GAP }
    val sheet = createBitmap(width, height)
    val canvas = Canvas(sheet)
    // Neither scheme's own background, so a screen's edge shows in both.
    canvas.drawColor(Color.rgb(188, 194, 200))
    canvas.drawText(title, GAP.toFloat(), TITLE - 12f, heading)
    text.textSize = LABEL_SIZE
    val smooth = Paint(Paint.FILTER_BITMAP_FLAG)
    var top = TITLE
    for (row in rows) {
        var left = GAP
        for (shot in row) {
            canvas.drawText(shot.look.title, left.toFloat(), top + LABEL - 10f, text)
            val place = RectF(left.toFloat(), (top + LABEL).toFloat(), (left + shot.look.width.scaled()).toFloat(), (top + LABEL + shot.look.height.scaled()).toFloat())
            shot.picture?.let { canvas.drawBitmap(halved(it, place.width()), null, place, smooth) }
            left += shot.look.width.scaled() + GAP
        }
        top += LABEL + row.maxOf { it.look.height.scaled() } + GAP
    }
    return sheet
}

// Shrunk by halves while it is more than twice what is wanted, so no line falls between two samples.
private fun halved(picture: Bitmap, width: Float): Bitmap {
    var now = picture
    while (now.width >= width * 2) now = Bitmap.createScaledBitmap(now, now.width / 2, now.height / 2, true)
    return now
}
