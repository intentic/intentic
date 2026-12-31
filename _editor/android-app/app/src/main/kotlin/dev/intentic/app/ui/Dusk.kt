package dev.intentic.app.ui

import android.animation.ValueAnimator
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.ComposeShader
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.animation.AccelerateDecelerateInterpolator
import androidx.annotation.DrawableRes
import androidx.core.graphics.createBitmap
import dev.intentic.app.R
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Sunset's picture behind the board (the web's skins/sunset.css and wallpapers.css, whose cuts of it these are): the
 * landscape at rest, dark enough to read cards over, and its lit cut let through in one soft pool where the cards leave
 * the horizon open ([light]). It covers the window from its middle and stays there, so a keyboard taking the board's foot
 * moves nothing.
 *
 * The picture, its veil and its scrims are read and laid together once per window size, off the main thread, into one
 * bitmap no larger than the part of the picture on screen: a frame draws one image. Until then, a frame or two, the
 * picture's own colours stand there.
 */
class Dusk(private val ui: Ui, private val host: View) : Drawable() {
    private val window = RectF()
    private val image = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
    private val before = Paint()
    private var rest: Bitmap? = null

    // The light: where its pool is, how strong it is drawn now and where that is going.
    private val glow = Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG)
    private val pooled = RectF()
    private var lit: Bitmap? = null
    private var pool: Pool? = null
    private var strength = 0f
    private var moving: ValueAnimator? = null

    override fun onBoundsChange(bounds: Rect) {
        val root = host.rootView
        val width = max(root.width, bounds.right)
        val height = max(root.height, bounds.bottom)
        if (width == 0 || height == 0 || window.width() == width.toFloat() && window.height() == height.toFloat()) return
        window.set(0f, 0f, width.toFloat(), height.toFloat())
        before.shader = LinearGradient(
            0f, 0f, 0f, window.height(),
            intArrayOf(ui.color(R.color.dusk_high), ui.color(R.color.dusk_middle), ui.color(R.color.dusk_low)), null, Shader.TileMode.CLAMP,
        )
        rest = null
        lit = null
        moving?.cancel()
        strength = 0f
        val pool = pool.also { this.pool = null }
        read(R.drawable.dusk_rest, ::scrims) { rest = it }
        pool?.let(::light)
    }

    /** Lights the picture at [next], or puts its light out: slowly, and never sliding across the board. */
    fun light(next: Pool) {
        // Not drawn yet, so not sized: kept for when it is.
        if (window.isEmpty) {
            pool = next
            return
        }
        val now = pool
        if (now != null && abs(next.y - now.y) < window.height() * SAME_PLACE) return go(Pool(now.y, next.strength))
        if (strength > 0f) return fade(0f) { pool = null; light(next) }
        go(next)
    }

    private fun go(to: Pool) {
        pool = to
        if (to.strength == strength && moving == null) return
        if (to.strength > 0f && lit == null) {
            read(R.drawable.dusk_lit, {}) {
                lit = it
                go(pool ?: return@read)
            }
            return
        }
        lit?.let { shade(it, to.y) }
        fade(to.strength)
    }

    private fun shade(picture: Bitmap, y: Float) {
        val reach = (window.width() * REACH).coerceIn(ui.px(REACH_LEAST), ui.px(REACH_MOST))
        val x = window.centerX()
        val pictured = BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply { setScale(window.width() / picture.width, window.height() / picture.height) })
        }
        val falling = RadialGradient(0f, 0f, 1f, FALL.map { (_, share) -> Color.argb((share * 255).roundToInt(), 0, 0, 0) }.toIntArray(), FALL.map { it.first }.toFloatArray(), Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply {
                setScale(reach, reach * FLAT)
                postTranslate(x, y)
            })
        }
        glow.shader = ComposeShader(pictured, falling, PorterDuff.Mode.DST_IN)
        pooled.set(x - reach, y - reach * FLAT, x + reach, y + reach * FLAT)
    }

    private fun fade(to: Float, then: () -> Unit = {}) {
        moving?.cancel()
        moving = ValueAnimator.ofFloat(strength, to).apply {
            duration = LIGHT_MS
            interpolator = AccelerateDecelerateInterpolator()
            addUpdateListener {
                strength = it.animatedValue as Float
                invalidateSelf()
                if (it.animatedFraction == 1f && moving === it) {
                    moving = null
                    then()
                }
            }
            start()
        }
    }

    // One cut of the picture as this window shows it: at once where it was read before, else as soon as it is.
    private fun read(@DrawableRes id: Int, over: (Canvas) -> Unit, done: (Bitmap) -> Unit) {
        val width = window.width()
        val height = window.height()
        val key = "$id:$width:$height"
        cuts[key]?.let(done) ?: Thread({
            val cut = cut(ui.context.resources, id, width, height, over)
            main.post {
                cuts.keys.removeAll { it.startsWith("$id:") }
                cuts[key] = cut
                if (width != window.width() || height != window.height()) return@post
                done(cut)
                invalidateSelf()
            }
        }, "dusk").start()
    }

    // The veil that takes the picture down toward the ground, the well under the header and the close at the edges.
    private fun scrims(canvas: Canvas) {
        val width = window.width()
        val height = window.height()
        canvas.drawColor(ui.color(R.color.dusk_veil))
        val well = Paint(Paint.DITHER_FLAG).apply {
            val dark = ui.color(R.color.dusk_scrim)
            shader = LinearGradient(0f, 0f, 0f, ui.px(WELL), intArrayOf(dark, ui.color(R.color.dusk_scrim_middle), dark and 0x00FFFFFF), floatArrayOf(0f, WELL_MIDDLE, 1f), Shader.TileMode.CLAMP)
        }
        canvas.drawRect(0f, 0f, width, ui.px(WELL), well)
        val edges = Paint(Paint.DITHER_FLAG).apply {
            val dark = ui.color(R.color.dusk_edge)
            shader = RadialGradient(0f, 0f, 1f, intArrayOf(dark and 0x00FFFFFF, dark), floatArrayOf(0.55f, 1f), Shader.TileMode.CLAMP).apply {
                setLocalMatrix(Matrix().apply {
                    setScale(width * 1.3f, height * 1.1f)
                    postTranslate(width * 0.5f, height * 0.3f)
                })
            }
        }
        canvas.drawRect(0f, 0f, width, height, edges)
    }

    override fun draw(canvas: Canvas) {
        canvas.save()
        canvas.clipRect(bounds)
        val rest = rest
        if (rest == null) canvas.drawRect(window, before) else canvas.drawBitmap(rest, null, window, image)
        if (strength > 0f && lit != null) {
            glow.alpha = (strength * 255).roundToInt()
            canvas.drawRect(pooled, glow)
        }
        canvas.restore()
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.OPAQUE", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = PixelFormat.OPAQUE

    private companion object {
        private val main = Handler(Looper.getMainLooper())

        // The cuts read, by picture and window: one of each, for the next screen made (a new look, a turn). Main thread.
        private val cuts = HashMap<String, Bitmap>()

        // The well under the header, 9rem deep and at its middle strength 3.25rem down (`--wallpaper-scrim`).
        const val WELL = 158.4f
        const val WELL_MIDDLE = 3.25f / 9f

        // The pool (sunset.css `.board-light`, the web's skins/lightFor.ts): how far it reaches, how flat it lies, and its light by the way out.
        const val REACH = 0.85f
        const val REACH_LEAST = 420f
        const val REACH_MOST = 1_100f
        const val FLAT = 0.72f
        val FALL = listOf(0f to 1f, 0.14f to 0.93f, 0.28f to 0.75f, 0.43f to 0.5f, 0.58f to 0.27f, 0.75f to 0.1f, 0.9f to 0.02f, 1f to 0f)
        const val LIGHT_MS = 1_800L

        // How far its room may move, of the window's height, before the light goes down and comes up there.
        const val SAME_PLACE = 0.08f

        /** The part of picture [id] that a window [width] by [height] px shows, covered from its middle, with [over] drawn on it in the window's own px. */
        fun cut(res: Resources, @DrawableRes id: Int, width: Float, height: Float, over: (Canvas) -> Unit): Bitmap {
            val whole = BitmapFactory.decodeResource(res, id, BitmapFactory.Options().apply { inScaled = false })
            val scale = max(width / whole.width, height / whole.height)
            val wide = (width / scale).roundToInt().coerceIn(1, whole.width)
            val tall = (height / scale).roundToInt().coerceIn(1, whole.height)
            val left = (whole.width - wide) / 2
            val top = (whole.height - tall) / 2
            val cut = createBitmap(wide, tall)
            val canvas = Canvas(cut)
            canvas.drawBitmap(whole, Rect(left, top, left + wide, top + tall), Rect(0, 0, wide, tall), null)
            whole.recycle()
            canvas.scale(wide / width, tall / height)
            over(canvas)
            return cut
        }
    }
}

/** The light in the picture: its middle, px down the window, and how strong it is, 0 to 1. */
class Pool(val y: Float, val strength: Float) {
    companion object {
        // The part of the picture that takes light, its horizon and the mist under it, as shares of its height; the openness
        // at which a light starts to show and is full; and what one keeps of itself on a board covered everywhere else.
        private const val BAND_TOP = 0.46f
        private const val BAND_FOOT = 0.86f
        private const val FAINT = 0.12f
        private const val FULL = 0.62f
        private const val BUSY = 0.4f

        /**
         * The light for a window [width] by [height] with [plates] on it (their tops and feet): the web's skins/lightFor.ts for
         * a board of one column, where a card is as wide as the window and only how far down it is matters.
         */
        fun between(plates: List<Pair<Float, Float>>, width: Float, height: Float): Pool {
            val tall = max(height, width * 9 / 16)
            val from = (height - tall) / 2 + tall * BAND_TOP
            val to = (height - tall) / 2 + tall * BAND_FOOT
            var at = from
            var open = 0f
            var moment = 0f
            for ((top, foot) in plates.filter { it.second > from && it.first < to }.sortedBy { it.first } + (to to to)) {
                if (top > at) {
                    open += top - at
                    moment += (top + at) / 2 * (top - at)
                }
                at = max(at, min(foot, to))
            }
            val share = open / (to - from)
            val rise = ((share - FAINT) / (FULL - FAINT)).coerceIn(0f, 1f)
            return Pool(if (open == 0f) (from + to) / 2 else moment / open, rise * rise * (3 - 2 * rise) * (BUSY + (1 - BUSY) * share))
        }
    }
}
