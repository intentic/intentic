package dev.intentic.app.shell

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Shader
import android.graphics.drawable.Drawable
import dev.intentic.app.R
import dev.intentic.app.core.SessionState
import dev.intentic.app.ui.Ui
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The account's avatar (the web's `Avatar.vue` as its account control draws it), [size] dp round and centred in its
 * bounds: the account's picture filling the circle (the web's `object-cover`) inside a hairline ring, or, while it has
 * none or it does not decode, the user glyph in a stronger ring. The picture is the core's, from the session
 * ([SessionState.SignedIn]'s `picture`), decoded once per size by the logos' cache.
 */
class AvatarFace(private val ui: Ui, private val size: Int = 30) : Drawable() {
    private val side = ui.dp(size)
    private val glyph = ui.icon(R.drawable.glyph_user, R.color.muted)
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = ui.px(1f)
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val fit = Matrix()
    private var data: String? = null
    private var bitmap: Bitmap? = null

    /** Shows [picture] (base64, as the core says it), or the glyph for none. */
    fun picture(picture: String?) {
        if (picture == data) return
        data = picture
        bitmap = picture?.let { Pictures.of(it, side) }
        fill.shader = bitmap?.let { BitmapShader(it, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
        place()
        invalidateSelf()
    }

    /** Whether a picture is drawn, rather than the glyph. */
    val pictured: Boolean get() = bitmap != null

    override fun getIntrinsicWidth(): Int = side

    override fun getIntrinsicHeight(): Int = side

    override fun onBoundsChange(bounds: android.graphics.Rect) = place()

    // The picture scaled to cover the circle and centred on it; the glyph at 16 of the 30.
    private fun place() {
        val box = bounds
        if (box.isEmpty) return
        val cx = box.exactCenterX()
        val cy = box.exactCenterY()
        bitmap?.let {
            val scale = max(side.toFloat() / it.width, side.toFloat() / it.height)
            fit.setScale(scale, scale)
            fit.postTranslate(cx - it.width * scale / 2, cy - it.height * scale / 2)
            fill.shader?.setLocalMatrix(fit)
        }
        val mark = ui.px(size * GLYPH).roundToInt()
        val left = (cx - mark / 2f).toInt()
        val top = (cy - mark / 2f).toInt()
        glyph.setBounds(left, top, left + mark, top + mark)
    }

    override fun draw(canvas: Canvas) {
        val cx = bounds.exactCenterX()
        val cy = bounds.exactCenterY()
        val radius = side / 2f
        if (bitmap != null) {
            canvas.drawCircle(cx, cy, radius, fill)
            ring.color = ui.color(R.color.line)
        } else {
            glyph.draw(canvas)
            ring.color = ui.color(R.color.line_strong)
        }
        canvas.drawCircle(cx, cy, radius - ring.strokeWidth / 2, ring)
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.TRANSLUCENT", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    private companion object {
        const val GLYPH = 16f / 30f
    }
}

/** The account's picture in [session], as the core says it; null signed out or with none. */
fun pictureOf(session: SessionState?): String? = (session as? SessionState.SignedIn)?.content?.picture
