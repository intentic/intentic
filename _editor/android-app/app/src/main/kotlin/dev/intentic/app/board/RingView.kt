package dev.intentic.app.board

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.util.LruCache
import android.view.View
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.createBitmap
import dev.intentic.app.R
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.ui.Baked
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A card's identity tile in its progress ring, drawn as the web's SegmentRing (`_editor/ui/.../SegmentRing.vue`): a tick
 * per checklist item, the items in hand part-lit (the info ink while the agent asks the reader), and the session's own
 * ending as a bead at 12 o'clock, whole once the card is finished. The disc inside counts the agents it started, in the
 * link's ink while their rows are open under the card.
 *
 * The disc, ticks and bead are baked into a bitmap per state and look, shared by every ring in that state, and drawn
 * with the faces' one bitmap paint ([Baked]): drawn live, their circles and arcs cost the board's first frame three
 * GPU programs of their own. The count is drawn live over it.
 *
 * [insetDp] stands between the ring and the view's edges, room for a finger where the ring is a press; a view given less
 * height than that keeps the ring where it was.
 */
class RingView(context: Context, private val sizeDp: Float = 22f, insetDp: Float = 0f) : View(context) {
    private val density = context.resources.displayMetrics.density
    private val side = (sizeDp * density).roundToInt()
    private val inset = (insetDp * density).roundToInt()
    private val digits = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        textSize = 10f * density
    }
    private var ring = Ring(segments = 1u, filled = 0u, active = 0u, asking = false, seal = RingSeal.Open)
    private var quiet = false
    private var children = 0
    private var open = false
    private var face: Bitmap? = null

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        digits.typeface = dev.intentic.app.ui.Ui(context).face(R.font.public_sans, 600)
    }

    /** [quiet]: a receipt's rim (an archived card), which states its count without arguing for it. [open]: its [children] are listed. */
    fun show(ring: Ring, quiet: Boolean, children: Int, open: Boolean = false) {
        if (face != null && ring == this.ring && quiet == this.quiet && children == this.children && open == this.open) return
        this.ring = ring
        this.quiet = quiet
        this.children = children
        this.open = open
        val key = Key(ring, quiet, side, context.getColor(R.color.content), context.getColor(R.color.accent), context.getColor(R.color.subtle), context.getColor(R.color.info), context.getColor(R.color.overlay))
        face = baked.get(key) ?: bake(key).also { baked.put(key, it) }
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(resolveSize(side + 2 * inset, widthMeasureSpec), resolveSize(side + 2 * inset, heightMeasureSpec))
    }

    override fun onDraw(canvas: Canvas) {
        if (face == null) show(ring, quiet, children, open)
        face?.let { canvas.drawBitmap(it, inset.toFloat(), inset.toFloat(), Baked.paint) }
        if (children > 0) {
            // The count, on the disc.
            digits.color = context.getColor(if (open) R.color.link else R.color.muted)
            val label = if (children > 99) "99+" else children.toString()
            val middle = inset + side / 2f
            canvas.drawText(label, middle, middle - (digits.descent() + digits.ascent()) / 2f, digits)
        }
    }

    /** What a ring's face depends on: its state, its size and the look's inks. */
    private data class Key(val ring: Ring, val quiet: Boolean, val side: Int, val content: Int, val accent: Int, val subtle: Int, val info: Int, val overlay: Int)

    private fun bake(key: Key): Bitmap {
        val bitmap = createBitmap(side, side)
        val canvas = Canvas(bitmap)
        val stroke = 1.5f * density
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke
            strokeCap = Paint.Cap.BUTT
        }
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        val ring = key.ring
        val content = key.content
        val lit = if (key.quiet) key.subtle else key.accent
        val ask = key.info
        val track = ColorUtils.setAlphaComponent(content, (0.12f * 255).roundToInt())
        val sealOpen = ColorUtils.setAlphaComponent(content, (0.24f * 255).roundToInt())
        val cx = side / 2f
        val cy = side / 2f
        val radius = (side - stroke) / 2f

        // The disc: an 18dp tile inside a 22dp ring.
        fill.color = key.overlay
        canvas.drawCircle(cx, cy, radius - stroke / 2f - 0.5f * density, fill)
        fill.color = ColorUtils.setAlphaComponent(content, (0.06f * 255).roundToInt())
        canvas.drawCircle(cx, cy, radius - stroke / 2f - 0.5f * density, fill)

        val circumference = (2 * PI * radius).toFloat()
        val bead = stroke * BEAD
        val seam = 2 * bead + 2 * SEAM_PAD * density
        val count = max(1, ring.segments.toInt())
        val roomy = (circumference - seam) / count >= MIN_SLOT * density
        val gap = if (count > 1 && roomy) GAP * density else 0f
        val slot = (circumference - seam + gap) / count
        val dash = slot - gap
        val shown = min(count, ring.filled.toInt())
        val held = min(count - shown, ring.active.toInt())
        val oval = RectF(cx - radius, cy - radius, cx + radius, cy + radius)

        fun arc(index: Int, color: Int) {
            val from = seam / 2f + index * slot
            paint.color = color
            canvas.drawArc(oval, -90f + degrees(from, radius), degrees(dash, radius), false, paint)
        }
        for (index in 0 until count) {
            when {
                index < shown -> arc(index, lit)
                index < shown + held -> arc(index, if (ring.asking) ask else ColorUtils.setAlphaComponent(lit, (HELD * 255).roundToInt()))
                else -> arc(index, track)
            }
        }
        fill.color = when (ring.seal) {
            RingSeal.Closed -> lit
            RingSeal.Active -> if (ring.asking) ask else ColorUtils.setAlphaComponent(lit, (HELD * 255).roundToInt())
            RingSeal.Open -> sealOpen
        }
        canvas.drawCircle(cx, cy - radius, bead, fill)
        return bitmap
    }

    private fun degrees(length: Float, radius: Float): Float = (length / radius * 180f / PI).toFloat()

    private companion object {
        // SegmentRing's own figures, in dp: below MIN_SLOT a slot cannot hold a tick and a gap, so the gaps close.
        const val MIN_SLOT = 5f
        const val GAP = 2.5f
        const val HELD = 0.45f
        const val BEAD = 1.1f
        const val SEAM_PAD = 2f

        // The faces in use, a few kilobytes each: a board's rings are a handful of states.
        val baked = LruCache<Key, Bitmap>(64)
    }
}
