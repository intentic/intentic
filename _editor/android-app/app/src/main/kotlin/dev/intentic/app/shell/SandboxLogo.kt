package dev.intentic.app.shell

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.util.Base64
import android.util.LruCache
import android.view.Gravity
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.core.SandboxLogo
import dev.intentic.app.ui.Lift
import dev.intentic.app.ui.Plate
import dev.intentic.app.ui.Shadow
import dev.intentic.app.ui.Ui
import kotlin.math.min

/**
 * A sandbox's logo (the web's `SandboxLogo.vue`) on the small raised tile the board's top bar, the sandbox sheet and the
 * new-agent sheet draw it on, 30 dp square and 9 round (the mock's `.sbx-logo`). Redesign area 3. On the tile stands the
 * owner's logo as the core read it ([SandboxLogo]): an uploaded picture filling the tile, clipped to its corners, as the
 * web's phone rail fills its tile; an uploaded SVG drawn the same way ([drawnLogo]); or a styled logo's icon in its
 * colour, 40 of the tile's 64 units as the web's SVG draws it. A sandbox with no logo, or one this build cannot draw,
 * shows its name's first letter.
 */
fun sandboxLogo(ui: Ui, name: String, logo: SandboxLogo? = null, size: Int = 30): LogoTile =
    LogoTile(ui, size).apply { show(name, logo) }

@SuppressLint("ViewConstructor")
class LogoTile internal constructor(private val ui: Ui, private val size: Int) : TextView(ui.context) {
    private val radius = ui.px(size * RADIUS)
    private var name: String? = null
    private var logo: SandboxLogo? = null
    private var picture: Bitmap? = null
    private var glyph: Drawable? = null
    private val picturePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val fit = Matrix()
    private val pictureBox = RectF()

    init {
        ui.style(this, Ui.Type(size * LETTER, 600, 1f))
        setTextColor(ui.color(R.color.logo_content))
        gravity = Gravity.CENTER
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        background = Plate(
            corners = FloatArray(4) { radius },
            colors = intArrayOf(ui.color(R.color.logo)),
            hair = ui.px(1f),
            shadow = Shadow.of(ui.context, Lift.RAISED, size * RADIUS, ui.night),
        )
        layoutParams = android.widget.LinearLayout.LayoutParams(ui.dp(size), ui.dp(size))
    }

    /** Shows [name]'s sandbox: its [logo], or its letter where it has none this build can draw. */
    fun show(name: String, logo: SandboxLogo?) {
        if (name == this.name && logo == this.logo) return
        this.name = name
        this.logo = logo
        picture = when (logo) {
            is SandboxLogo.Picture -> Pictures.of(logo.content.data, ui.dp(size))
            is SandboxLogo.Drawing -> Pictures.drawn(logo.content.svg, ui.dp(size), ui.night)
            else -> null
        }
        glyph = (logo as? SandboxLogo.Glyph)?.let { glyphOf(it.content.icon, it.content.color) }
        picturePaint.shader = picture?.let { BitmapShader(it, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
        text = if (picture == null && glyph == null) letterOf(name) else ""
        placeLogo()
        invalidate()
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
        super.onSizeChanged(width, height, oldWidth, oldHeight)
        placeLogo()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (picture != null) {
            val corner = min(radius, min(pictureBox.width(), pictureBox.height()) / 2)
            canvas.drawRoundRect(pictureBox, corner, corner, picturePaint)
        }
        glyph?.draw(canvas)
    }

    // The picture fitted whole into the tile and centred (the web's `object-contain`); the glyph centred at its share.
    private fun placeLogo() {
        if (width == 0 || height == 0) return
        picture?.let { bitmap ->
            val scale = min(width.toFloat() / bitmap.width, height.toFloat() / bitmap.height)
            val drawnWidth = bitmap.width * scale
            val drawnHeight = bitmap.height * scale
            pictureBox.set(0f, 0f, drawnWidth, drawnHeight)
            pictureBox.offset((width - drawnWidth) / 2, (height - drawnHeight) / 2)
            fit.setScale(scale, scale)
            fit.postTranslate(pictureBox.left, pictureBox.top)
            picturePaint.shader?.setLocalMatrix(fit)
        }
        glyph?.let { drawable ->
            val side = (min(width, height) * GLYPH).toInt()
            val left = (width - side) / 2
            val top = (height - side) / 2
            drawable.setBounds(left, top, left + side, top + side)
        }
    }

    private fun glyphOf(icon: String, color: String): Drawable? {
        val drawable = LogoGlyphs.drawable(icon).takeIf { it != 0 } ?: return null
        val ink = try {
            Color.parseColor(color)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return context.getDrawable(drawable)?.mutate()?.apply { setTint(ink) }
    }
}

/** Its letter, as the web upper-cases it; a name with none draws none. */
fun letterOf(name: String): String = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase().orEmpty()

/**
 * Uploaded logos and the account's picture ([AvatarFace]), decoded once per size they are drawn at. A logo is at most
 * 150 kB of base64 (the api-contract's `ImageDataUrlSchema`), up to 512 px square from the web's cropper; it is decoded
 * at the smallest power-of-two step still as large as the tile, so a 30 dp tile holds a 128 px bitmap rather than a 1 MB
 * one.
 */
internal object Pictures {
    // [night] is a drawing's alone: a picture looks the same in either look.
    private data class Key(val data: String, val px: Int, val night: Boolean = false)

    private val decoded = object : LruCache<Key, Bitmap>(4 * 1024 * 1024) {
        override fun sizeOf(key: Key, value: Bitmap): Int = value.byteCount
    }

    fun of(data: String, px: Int): Bitmap? {
        val key = Key(data, px)
        decoded.get(key)?.let { return it }
        val bytes = try {
            Base64.decode(data, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return null
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (min(bounds.outWidth, bounds.outHeight) / (sample * 2) >= px) sample *= 2
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return null
        decoded.put(key, bitmap)
        return bitmap
    }

    /** An uploaded SVG's picture ([drawnLogo]), kept as a decoded one is. */
    fun drawn(svg: String, px: Int, night: Boolean): Bitmap? {
        val key = Key(svg, px, night)
        return decoded.get(key) ?: drawnLogo(svg, px, night)?.also { decoded.put(key, it) }
    }
}

// The mock's 14 px letter on a 30 px tile, 9 round: the same proportions at any size.
private const val LETTER = 14f / 30f
private const val RADIUS = 9f / 30f
// A styled logo's icon fills the tile: each drawable is the web's whole 64-unit picture, its margin included (ui
// `logoStyle.ts`, LogoGlyphs.kt).
private const val GLYPH = 1f
