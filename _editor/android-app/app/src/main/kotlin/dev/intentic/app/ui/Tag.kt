package dev.intentic.app.ui

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.drawable.Drawable
import androidx.annotation.ColorInt
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.core.graphics.ColorUtils
import dev.intentic.app.R

/** What a state means, not what colour it is: the web's one tone vocabulary (`tone.ts`), each with its ink. */
enum class Tone(@ColorRes val ink: Int) {
    SUCCESS(R.color.success),
    WARNING(R.color.warning),
    DANGER(R.color.danger),
    INFO(R.color.info),
    NEUTRAL(R.color.subtle),
    PRIMARY(R.color.accent),
}

/**
 * How a tag says its word, as the web's `StatusBadge.vue` does: words with a glyph before them and no box round them. A
 * [loud] one asks the reader to act: the tone's dot lit, before words in the tone. [glyph] is one of the thing itself (a
 * pause for a spent allowance), else the tone's dot.
 */
data class Tag(val tone: Tone, val loud: Boolean, @DrawableRes val glyph: Int? = null) {
    /** The words wear the tone only for what asks, what went wrong and what is new; the rest let the glyph say it. */
    val words: Int get() = if (loud || tone in SPEAKS) tone.ink else R.color.muted

    private companion object {
        val SPEAKS = setOf(Tone.WARNING, Tone.DANGER, Tone.PRIMARY)
    }
}

/** A tag's dot, [size] px across in a box as wide; a lit one glows past it (`ui-tag-lamp`), which its host leaves unclipped. */
class Lamp(@ColorInt private val ink: Int, private val size: Float, lit: Boolean) : Drawable() {
    private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ink }
    private val glow = if (!lit) null else Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(0f, 0f, size * GLOW, ColorUtils.setAlphaComponent(ink, GLOW_ALPHA), Color.TRANSPARENT, Shader.TileMode.CLAMP)
    }

    override fun getIntrinsicWidth(): Int = size.toInt()

    override fun getIntrinsicHeight(): Int = size.toInt()

    override fun draw(canvas: Canvas) {
        val saved = canvas.save()
        canvas.translate(bounds.exactCenterX(), bounds.exactCenterY())
        glow?.let { canvas.drawCircle(0f, 0f, size * GLOW, it) }
        canvas.drawCircle(0f, 0f, size / 2, dot)
        canvas.restoreToCount(saved)
    }

    override fun setAlpha(alpha: Int) {
        dot.alpha = alpha
    }

    override fun setColorFilter(filter: ColorFilter?) {
        dot.colorFilter = filter
    }

    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    private companion object {
        /** How far the glow reaches, in the dot's own widths, and how strong it starts. */
        const val GLOW = 1.25f
        const val GLOW_ALPHA = 110
    }
}
