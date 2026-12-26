package dev.intentic.app.shell

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import android.view.View
import androidx.annotation.RequiresApi
import dev.intentic.app.R
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui
import kotlin.math.roundToInt

/**
 * The frosted glass the foot's two halves are made of (the [Dock]'s tabs and the [AskLine]), a pill [tall] dp high and as
 * wide as it is asked to be drawn. In one pass: its drop, the canvas, the screen behind it blurred and saturated a little
 * (API 31+, while a native screen is there), the glass's tint, and its lit lip and hairline.
 */
internal class Glass(private val ui: Ui, tall: Int) {
    /** The screen the glass stands on, which it blurs on API 31+. */
    var backdrop: View? = null

    /** Whether what stands under the glass is blurred into it: a native screen, on API 31+. */
    var frosted = false
        private set

    private val radius = ui.px(tall / 2f)
    private val drop = Shadow.of(ui.context, Lift.DOCK, tall / 2f, ui.night)
    private val ground = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.canvas) }
    private val tint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ui.color(R.color.dock) }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
        color = ui.color(R.color.dock_edge)
    }
    // The lip: the hairline's top half lit, fading out down the rounded ends (the kit's `inset 0 1px 0`).
    private val lip = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
        shader = LinearGradient(0f, 0f, 0f, ui.px(tall.toFloat()) * LIP_DEPTH, ui.color(R.color.dock_lip), Color.TRANSPARENT, Shader.TileMode.CLAMP)
    }
    private val blur: GlassBlur? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) GlassBlur(ui) else null
    private val bounds = Rect()
    private val box = RectF()
    private val outline = Path()

    /** Blurs what is under it from now on, or not; whether that changed anything. */
    fun frosted(on: Boolean): Boolean {
        val next = on && blur != null
        if (next == frosted) return false
        frosted = next
        return true
    }

    /** The pill on [host], from [left] to [right] px across it. */
    fun draw(canvas: Canvas, host: View, left: Float, right: Float) {
        shape(host, left, right)
        bounds.set(left.roundToInt(), 0, right.roundToInt(), host.height)
        drop.draw(canvas, bounds)
        canvas.save()
        canvas.clipPath(outline)
        canvas.drawRect(box, ground)
        val behind = backdrop
        if (frosted && behind != null && blur != null && canvas.isHardwareAccelerated) blur.draw(canvas, host, behind, bounds.left, bounds.right)
        canvas.drawRect(box, tint)
        canvas.restore()
        val inner = ui.px(0.5f)
        canvas.drawRoundRect(left + inner, inner, right - inner, host.height - inner, radius - inner, radius - inner, edge)
        canvas.drawRoundRect(left + inner, inner, right - inner, host.height - inner, radius - inner, radius - inner, lip)
    }

    /** What the pill holds, kept inside it while it is narrower than its [host]. */
    fun clip(canvas: Canvas, host: View, left: Float, right: Float) {
        shape(host, left, right)
        canvas.clipPath(outline)
    }

    private fun shape(host: View, left: Float, right: Float) {
        if (box.left == left && box.right == right && box.bottom == host.height.toFloat() && !outline.isEmpty) return
        box.set(left, 0f, right, host.height.toFloat())
        outline.reset()
        outline.addRoundRect(box, radius, radius, Path.Direction.CW)
    }

    private companion object {
        /** How far down the glass its lip's light reaches before it is gone. */
        const val LIP_DEPTH = 0.5f
    }
}

/**
 * The screen under the glass, blurred: a [RenderNode] that replays the screen's own drawing (its children's display
 * lists, not a copy of their pixels), set off so the part under the capsule lines up with it, then blurred and lifted in
 * saturation by the GPU. It is replayed at a quarter of the size and drawn back up four times: a blur leaves nothing a
 * quarter's pixels cannot hold. On the emulator's software GPU a fling under full-size blur ran 32 ms a frame at the
 * median and 57 to 65 at the 90th percentile; at a quarter it measured as the same dock with no blur at all, 32 and 48.
 * Recorded again whenever the capsule draws; the screen's views keep their own lists, so this costs the screen's top
 * level and the blur. Only a native screen is ever under it: a page stops above the dock, and a WebView's drawing is not
 * replayed twice.
 */
@RequiresApi(Build.VERSION_CODES.S)
private class GlassBlur(ui: Ui) {
    private val node = RenderNode("dock glass")
    private val reach = ui.dp(REACH)
    private val here = IntArray(2)
    private val there = IntArray(2)

    init {
        val blur = ui.px(BLUR) / SCALE
        val saturate = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(SATURATION) })
        node.setRenderEffect(RenderEffect.createChainEffect(RenderEffect.createColorFilterEffect(saturate), RenderEffect.createBlurEffect(blur, blur, Shader.TileMode.CLAMP)))
    }

    /** What [behind] shows under [glass] from [left] to [right] (px across it). */
    fun draw(canvas: Canvas, glass: View, behind: View, left: Int, right: Int) {
        glass.getLocationInWindow(here)
        here[0] += left
        behind.getLocationInWindow(there)
        val width = (right - left + 2 * reach + SCALE - 1) / SCALE
        val height = (glass.height + 2 * reach + SCALE - 1) / SCALE
        node.setPosition(0, 0, width, height)
        val recording = node.beginRecording(width, height)
        try {
            recording.scale(1f / SCALE, 1f / SCALE)
            recording.translate((there[0] - here[0] + reach).toFloat(), (there[1] - here[1] + reach).toFloat())
            behind.draw(recording)
        } finally {
            node.endRecording()
        }
        canvas.save()
        canvas.translate((left - reach).toFloat(), -reach.toFloat())
        canvas.scale(SCALE.toFloat(), SCALE.toFloat())
        canvas.drawRenderNode(node)
        canvas.restore()
    }

    private companion object {
        /** The blur's radius, dp: what is under the glass reads as colour and shape, never as words. */
        const val BLUR = 22f
        /** Past the capsule's edges, so the blur at them has what is beside it to spread rather than the edge itself. */
        const val REACH = 24
        /** A little more colour than the screen has, as frosted glass seems to: blurring greys what it spreads. */
        const val SATURATION = 1.5f
        /** The screen is replayed at 1 / SCALE of its size, and blurred there. */
        const val SCALE = 4
    }
}
