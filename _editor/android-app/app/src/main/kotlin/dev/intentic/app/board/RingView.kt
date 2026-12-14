package dev.intentic.app.board

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import androidx.core.graphics.ColorUtils
import dev.intentic.app.R
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A card's identity tile in its progress ring, drawn as the web's SegmentRing (`_editor/ui/.../SegmentRing.vue`): a tick
 * per checklist item, the items in hand part-lit (the info ink while the agent asks the reader), and the session's own
 * ending as a bead at 12 o'clock, whole once the card is finished. The disc inside counts the agents it started.
 */
class RingView(context: Context, private val sizeDp: Float = 22f) : View(context) {
    private val density = context.resources.displayMetrics.density
    private val stroke = 1.5f * density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = stroke
        strokeCap = Paint.Cap.BUTT
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val digits = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        textSize = 10f * density
    }
    private val oval = RectF()
    private var ring = Ring(segments = 1u, filled = 0u, active = 0u, asking = false, seal = RingSeal.Open)
    private var quiet = false
    private var children = 0

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        digits.typeface = dev.intentic.app.ui.Ui(context).face(R.font.public_sans, 600)
    }

    /** [quiet]: a receipt's rim (an archived card), which states its count without arguing for it. */
    fun show(ring: Ring, quiet: Boolean, children: Int) {
        if (ring == this.ring && quiet == this.quiet && children == this.children) return
        this.ring = ring
        this.quiet = quiet
        this.children = children
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val side = (sizeDp * density).roundToInt()
        setMeasuredDimension(side, side)
    }

    override fun onDraw(canvas: Canvas) {
        val content = context.getColor(R.color.content)
        val lit = context.getColor(if (quiet) R.color.subtle else R.color.accent)
        val ask = context.getColor(R.color.info)
        val track = ColorUtils.setAlphaComponent(content, (0.12f * 255).roundToInt())
        val sealOpen = ColorUtils.setAlphaComponent(content, (0.24f * 255).roundToInt())
        val cx = width / 2f
        val cy = height / 2f
        val radius = (min(width, height) - stroke) / 2f

        // The disc: an 18dp tile inside a 22dp ring, counting the agents it started where it started any.
        fill.color = context.getColor(R.color.overlay)
        canvas.drawCircle(cx, cy, radius - stroke / 2f - 0.5f * density, fill)
        fill.color = ColorUtils.setAlphaComponent(content, (0.06f * 255).roundToInt())
        canvas.drawCircle(cx, cy, radius - stroke / 2f - 0.5f * density, fill)
        if (children > 0) {
            digits.color = context.getColor(R.color.muted)
            val label = if (children > 99) "99+" else children.toString()
            canvas.drawText(label, cx, cy - (digits.descent() + digits.ascent()) / 2f, digits)
        }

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
        oval.set(cx - radius, cy - radius, cx + radius, cy + radius)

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
    }

    private fun degrees(length: Float, radius: Float): Float = (length / radius * 180f / PI).toFloat()

    private companion object {
        // SegmentRing's own figures, in dp: below MIN_SLOT a slot cannot hold a tick and a gap, so the gaps close.
        const val MIN_SLOT = 5f
        const val GAP = 2.5f
        const val HELD = 0.45f
        const val BEAD = 1.1f
        const val SEAM_PAD = 2f
    }
}
