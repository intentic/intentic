package dev.intentic.app.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.util.LruCache
import androidx.annotation.ColorInt
import androidx.core.graphics.createBitmap
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * A plate: the one face every raised thing here is drawn with, after the web's "elevation is light, not lines" (the
 * kit's semantic-colors.css). A rounded fill, flat or a CSS-angled gradient; the fine hatch a picked thing wears; a lit
 * lip along its top edge (`inset 0 1px 0`); a hairline edge; and under it all a soft drop, drawn from a [Shadow] baked
 * once per shape and density rather than a view's `elevation`. The drop falls outside the plate's bounds, so whatever
 * holds a plate with a drop must not clip its children there (`clipChildren = false`), or must leave room inside.
 *
 * Every paint, shader and path is made when the bounds change, never while drawing, so a plate costs a list a few
 * draw calls per frame and no allocation. And every kind of draw a plate makes is one the GPU compiles a program for
 * on the first frame after an install (a few tens of ms each on a phone, more on the emulator), so plates share
 * programs wherever the pixels allow: a fill's gradient is cut to its two-stop form where it can be, the lip and the
 * drop are bitmaps drawn with one paint ([Baked]), and a plate whose fill only it would draw (a gradient of three
 * colours, a translucent one, a hatch, mixed corners) is baked whole into a bitmap of its size. A flat fill and an
 * opaque two-stop gradient, a card's, are drawn live: every card shares them, and a card is too big to bake per size.
 */
class Plate(
    /** Corner radii in px: top-left, top-right, bottom-right, bottom-left. */
    private val corners: FloatArray,
    /** The fill's colours along [angle], at [stops] (null: evenly); one colour for a flat fill. */
    @ColorInt private val colors: IntArray,
    private val stops: FloatArray? = null,
    /** CSS's gradient angle: 180 runs top to bottom, 145 from the top left to the bottom right. */
    private val angle: Float = 180f,
    @ColorInt private val lip: Int = Color.TRANSPARENT,
    @ColorInt private val edge: Int = Color.TRANSPARENT,
    @ColorInt private val hatch: Int = Color.TRANSPARENT,
    /** One device pixel's worth of the web's 1px: the lip's depth, the edge's and a hatch line's width. */
    private val hair: Float,
    private val shadow: Shadow? = null,
) : Drawable() {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = colors[0] }
    private val lipPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = lip }
    private val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = edge
        style = Paint.Style.STROKE
        strokeWidth = hair
    }
    private val hatchPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shape = Path()
    private val lit = Path()
    private val ring = Path()
    private val box = RectF()
    private val inner = RectF()
    // One radius all round: the fill, hatch and edge are round rects, which the GPU draws as such, rather than paths it
    // tessellates on every frame (a cost the first frame of a board full of plates paid on the emulator's software GPU).
    private val round = corners.all { it == corners[0] }
    private val radius = corners[0]
    // The fill's colours less any run of one colour at either end, which the clamp paints past the line's ends just the
    // same: the first and last kept, or null for a flat fill.
    private val span: IntRange? = if (colors.all { it == colors[0] }) null else {
        var first = 0
        var last = colors.lastIndex
        while (colors[first + 1] == colors[first]) first++
        while (colors[last - 1] == colors[last]) last--
        first..last
    }
    // Drawn from a bitmap of its size, baked once (fill, hatch, lip and edge): a plate whose hatch, shape or fill would
    // cost the GPU a program of its own. A fill's does where it is not a card's form: three colours or more, or any of
    // them translucent, which Skia blends in another program.
    private val baked = hatch != Color.TRANSPARENT || !round || span?.let { it.last - it.first > 1 || it.any { at -> Color.alpha(colors[at]) != 0xFF } } == true
    // The lip, as baked slices; null on a baked plate, whose lip is cut as a path into its bake.
    private var lips: Lip? = null
    // A baked plate's face at its size.
    private var face: Bitmap? = null

    override fun onBoundsChange(bounds: Rect) {
        if (baked) {
            face = if (bounds.isEmpty) null else bake(bounds.width(), bounds.height())
            box.set(bounds)
            return
        }
        prepare(RectF(bounds))
    }

    // Every paint, shader and path for a plate over [at].
    private fun prepare(at: RectF) {
        box.set(at)
        lips = if (round && lip != Color.TRANSPARENT && !baked) Lip.of(radius, box.width().toInt(), box.height().toInt(), hair, lip) else null
        val cut = lip != Color.TRANSPARENT && lips == null
        shape.reset()
        if (!round || cut) shape.addRoundRect(box, radii(corners), Path.Direction.CW)
        fill.shader = fillShader()
        if (cut) {
            // What a lip is in CSS: the shape less itself moved down by the lip's depth, a sliver along the top edge.
            lit.reset()
            lit.addRoundRect(box.left, box.top + hair, box.right, box.bottom + hair, radii(corners), Path.Direction.CW)
            lit.op(shape, Path.Op.REVERSE_DIFFERENCE)
        }
        if (edge != Color.TRANSPARENT) {
            inner.set(box.left + hair / 2, box.top + hair / 2, box.right - hair / 2, box.bottom - hair / 2)
            ring.reset()
            if (!round) ring.addRoundRect(inner, radii(corners, -hair / 2), Path.Direction.CW)
        }
        if (hatch != Color.TRANSPARENT) hatchPaint.shader = hatching(hatch, hair)
    }

    // The fill's shader: none for a flat fill; else its gradient along the [span] of it, so that a fill falling from a
    // sheen to its plain colour is a two-stop gradient, which the GPU draws with the one program a card's uses, whatever
    // the colours, angle or size.
    private fun fillShader(): Shader? {
        val span = span ?: return null
        val at = stops ?: FloatArray(colors.size) { it / (colors.size - 1f) }
        val from = at[span.first]
        val to = at[span.last]
        if (to <= from) return gradient(box, angle, colors, stops)
        val kept = colors.copyOfRange(span.first, span.last + 1)
        val placed = if (kept.size == 2) null else FloatArray(kept.size) { (at[span.first + it] - from) / (to - from) }
        return gradient(box, angle, kept, placed, from, to)
    }

    private fun radii(of: FloatArray, by: Float = 0f) = FloatArray(8) { max(0f, of[it / 2] + by) }

    /** The 1px lines every 6px of `repeating-linear-gradient(135deg, …)`: one repeating shader along the diagonal. */
    private fun hatching(@ColorInt ink: Int, px: Float): Shader {
        val period = PERIOD * px
        val step = period / SQRT2
        return LinearGradient(0f, 0f, step, step, intArrayOf(ink, ink, Color.TRANSPARENT, Color.TRANSPARENT), floatArrayOf(0f, px / period, px / period, 1f), Shader.TileMode.REPEAT)
    }

    // A baked plate's face at [width] by [height], drawn once into a bitmap shared by every plate of its kind and size.
    private fun bake(width: Int, height: Int): Bitmap {
        val key = "$width:$height:${corners.contentToString()}:${colors.contentToString()}:${stops?.contentToString()}:$angle:$lip:$edge:$hatch:$hair"
        return Baked.faces.get(key) ?: createBitmap(width, height).also {
            prepare(RectF(0f, 0f, width.toFloat(), height.toFloat()))
            paint(Canvas(it))
            Baked.faces.put(key, it)
        }
    }

    override fun draw(canvas: Canvas) {
        shadow?.draw(canvas, bounds)
        if (baked) {
            face?.let { canvas.drawBitmap(it, bounds.left.toFloat(), bounds.top.toFloat(), Baked.paint) }
        } else {
            paint(canvas)
        }
    }

    // The plate itself, over [box]: its fill, hatch, lip and edge.
    private fun paint(canvas: Canvas) {
        if (round) {
            canvas.drawRoundRect(box, radius, radius, fill)
            if (hatch != Color.TRANSPARENT) canvas.drawRoundRect(box, radius, radius, hatchPaint)
        } else {
            canvas.drawPath(shape, fill)
            if (hatch != Color.TRANSPARENT) canvas.drawPath(shape, hatchPaint)
        }
        val lips = lips
        if (lips != null) lips.draw(canvas, bounds) else if (lip != Color.TRANSPARENT) canvas.drawPath(lit, lipPaint)
        if (edge != Color.TRANSPARENT) {
            val r = max(0f, radius - hair / 2)
            if (round) canvas.drawRoundRect(inner, r, r, edgePaint) else canvas.drawPath(ring, edgePaint)
        }
    }

    override fun getOutline(outline: Outline) {
        val radius = corners[0]
        if (corners.all { it == radius }) outline.setRoundRect(bounds, radius) else outline.setRect(bounds)
        outline.alpha = 0f
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.TRANSLUCENT", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    companion object {
        private const val SQRT2 = 1.4142135f
        /** The hatch's period in CSS px (`transparent 1px 6px`). */
        private const val PERIOD = 6f

        /**
         * A CSS `linear-gradient(<angle>deg, …)` over [box]: its line through the centre, as long as the box's
         * projection; or the part of that line from [from] to [to] of the way along it.
         */
        fun gradient(box: RectF, angle: Float, colors: IntArray, stops: FloatArray?, from: Float = 0f, to: Float = 1f): Shader {
            val radians = Math.toRadians(angle.toDouble())
            val dx = sin(radians).toFloat()
            val dy = -cos(radians).toFloat()
            val half = (abs(box.width() * dx) + abs(box.height() * dy)) / 2
            val x = box.centerX() - dx * half
            val y = box.centerY() - dy * half
            return LinearGradient(x + 2 * dx * half * from, y + 2 * dy * half * from, x + 2 * dx * half * to, y + 2 * dy * half * to, colors, stops, Shader.TileMode.CLAMP)
        }
    }
}

/**
 * What the faces' bitmaps are drawn with: one paint, unscaled or stretched along a uniform run, so that every baked
 * drop, lip, plate, ring and shade a frame draws shares the GPU's one program for them.
 */
object Baked {
    val paint = Paint(Paint.FILTER_BITMAP_FLAG)

    /** Whole plates baked by size ([Plate]'s `baked`): a picked tile, a picked row; a few megabytes at most. */
    internal val faces = object : LruCache<String, Bitmap>(FACES) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    private const val FACES = 4 * 1024 * 1024
}

/**
 * A round plate's lit lip, the shape less itself moved down by the lip's depth, baked once per corner radius, depth,
 * colour and (for a plate narrower than its two corners) width: a bitmap rather than the cut path, which the GPU
 * tessellates and masks with programs of their own. Drawn in three slices, its corners and its middle stretched
 * between them; the lip runs no lower than its corners, so a slice is as deep as the corner radius and the lip.
 */
private class Lip private constructor(private val bitmap: Bitmap, private val corner: Int) {
    private val src = Rect()
    private val dst = Rect()

    fun draw(canvas: Canvas, plate: Rect) {
        val wide = bitmap.width
        val deep = bitmap.height
        if (plate.width() <= wide) {
            piece(canvas, 0, wide, plate.left, plate.left + wide, plate.top, deep)
            return
        }
        piece(canvas, 0, corner, plate.left, plate.left + corner, plate.top, deep)
        piece(canvas, corner, corner + 1, plate.left + corner, plate.right - corner, plate.top, deep)
        piece(canvas, corner + 1, wide, plate.right - corner, plate.right, plate.top, deep)
    }

    private fun piece(canvas: Canvas, sl: Int, sr: Int, dl: Int, dr: Int, top: Int, deep: Int) {
        if (sr <= sl || dr <= dl) return
        src.set(sl, 0, sr, deep)
        dst.set(dl, top, dr, top + deep)
        canvas.drawBitmap(bitmap, src, dst, Baked.paint)
    }

    companion object {
        private val baked = HashMap<String, Lip>()

        /** The lip of a plate [width] by [height] px of corner [radius] px, [depth] px deep, in [color]. Main thread. */
        fun of(radius: Float, width: Int, height: Int, depth: Float, @ColorInt color: Int): Lip {
            // Skia's rule for corners too round for their box: all scaled down alike until they fit.
            val r = if (radius <= 0f) 0f else radius * min(1f, min(width, height) / (2 * radius))
            val corner = ceil(r).toInt()
            val wide = max(1, min(width, 2 * corner + 1))
            return baked.getOrPut("$r:$depth:$color:$wide") {
                // Tall enough that the corners keep their radius; only the top, where the lip is, is kept.
                val tall = 2f * corner + 2f + depth
                val shape = Path().apply { addRoundRect(0f, 0f, wide.toFloat(), tall, r, r, Path.Direction.CW) }
                val lit = Path().apply {
                    addRoundRect(0f, depth, wide.toFloat(), tall + depth, r, r, Path.Direction.CW)
                    op(shape, Path.Op.REVERSE_DIFFERENCE)
                }
                val bitmap = createBitmap(wide, ceil(r + depth).toInt() + 1)
                Canvas(bitmap).drawPath(lit, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color })
                Lip(bitmap, corner)
            }
        }
    }
}

/**
 * One CSS box-shadow layer, in CSS px (dp here): `x y blur spread colour`.
 */
class Drop(val x: Float, val y: Float, val blur: Float, val spread: Float, @ColorInt val color: Int)

/**
 * The drops the faces cast, per look (the approved mock's `--card-shadow`, `--btn-shadow` and the rest, which are the
 * web's own: the kit's `--ui-drop` and `--ui-drop-sm`, Sanctum's plates' and the wallpaper card's drop).
 */
enum class Lift(val day: Array<Drop>, val night: Array<Drop>) {
    /** A board card: the mock's light drop in the room's warm brown; by night the web's card on a picture. */
    CARD(
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x1A4A381E), Drop(0f, 12f, 28f, -14f, 0x384A381E)),
        arrayOf(Drop(0f, 2f, 4f, -1f, 0x8C000000.toInt()), Drop(0f, 14f, 30f, -12f, 0xBF000000.toInt())),
    ),
    /** A button's plate: the kit's `--ui-drop-sm`. */
    BUTTON(
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x143D2816), Drop(0f, 3f, 8f, -4f, 0x293D2816)),
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x66060402), Drop(0f, 3f, 8f, -4f, 0x80060402.toInt())),
    ),
    /** A committing plate by night (Sanctum's limestone and verdigris) sits a little higher. */
    COMMIT(
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x143D2816), Drop(0f, 3f, 8f, -4f, 0x293D2816)),
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x73060402), Drop(0f, 4f, 12f, -6f, 0x99060402.toInt())),
    ),
    /** A raised tray (the composer): the kit's `--ui-drop`. */
    TRAY(
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x0F3D2816), Drop(0f, 12f, 28f, -14f, 0x3D3D2816)),
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x59060402), Drop(0f, 12f, 28f, -14f, 0xB3060402.toInt())),
    ),
    /** A picked thing, raised out of its tray: the mock's `--plate-shadow`. */
    RAISED(
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x1F4A381E), Drop(0f, 6f, 14f, -8f, 0x474A381E)),
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x66060402), Drop(0f, 3f, 8f, -4f, 0x80060402.toInt())),
    ),
    /** The dock floating over the screens (shell/Dock.kt): a soft, wide drop that sets it off what scrolls under it. */
    DOCK(
        arrayOf(Drop(0f, 1f, 3f, 0f, 0x144A381E), Drop(0f, 10f, 30f, -6f, 0x2E4A381E)),
        arrayOf(Drop(0f, 1f, 2f, 0f, 0x80060402.toInt()), Drop(0f, 12f, 32f, -8f, 0xB3060402.toInt())),
    ),
    /** The floating New agent: the mock's `--fab-shadow`. */
    FLOAT(
        arrayOf(Drop(0f, 2f, 4f, 0f, 0x1F783C0A), Drop(0f, 14f, 28f, -12f, 0x59783C0A)),
        arrayOf(Drop(0f, 2f, 4f, 0f, 0x80060402.toInt()), Drop(0f, 16f, 30f, -12f, 0xCC060402.toInt())),
    ),
}

/**
 * A drop baked once, in its colours, into a bitmap and drawn by slices around any plate of its corner radius: the bands
 * outside the plate (stretched along their middles) and the four corner squares the plate's rounding leaves open. The
 * plate's own area is cut out of the bake, as CSS never draws a box-shadow under its box, and is never drawn, so a drop
 * adds no overdraw under the plate. One per lift, radius, look and density, shared by every plate that casts it. Baked
 * in its colours rather than as alpha tinted while drawing, it shares its GPU program with the other baked faces
 * ([Baked]).
 */
class Shadow private constructor(private val bitmap: Bitmap, private val reach: Rect, private val cornerX: Int, private val cornerY: Int, private val radius: Int) {
    private val src = Rect()
    private val dst = Rect()

    fun draw(canvas: Canvas, plate: Rect) {
        val w = bitmap.width
        val h = bitmap.height
        // How far in from each corner the bands keep the bake's own corner, never past the plate's middle.
        val cx = min(cornerX, plate.width() / 2)
        val cy = min(cornerY, plate.height() / 2)
        val midX = reach.left + cornerX
        val midY = reach.top + cornerY
        // Columns of a band across the top or bottom: outside left, corner, stretch, corner, outside right.
        val srcX = intArrayOf(0, reach.left, reach.left + cx, midX, midX + 1, w - reach.right - cx, w - reach.right, w)
        val dstX = intArrayOf(plate.left - reach.left, plate.left, plate.left + cx, plate.left + cx, plate.right - cx, plate.right - cx, plate.right, plate.right + reach.right)
        val srcY = intArrayOf(0, reach.top, reach.top + cy, midY, midY + 1, h - reach.bottom - cy, h - reach.bottom, h)
        val dstY = intArrayOf(plate.top - reach.top, plate.top, plate.top + cy, plate.top + cy, plate.bottom - cy, plate.bottom - cy, plate.bottom, plate.bottom + reach.bottom)
        // Bands above and below.
        for ((rowSrc, rowDst) in listOf(0 to 0, 6 to 6)) {
            for (column in COLUMNS) {
                piece(canvas, srcX[column.first], srcY[rowSrc], srcX[column.second], srcY[rowSrc + 1], dstX[column.first], dstY[rowDst], dstX[column.second], dstY[rowDst + 1])
            }
        }
        // Bands beside.
        for (side in listOf(0, 6)) {
            for (row in COLUMNS.subList(1, 4)) {
                piece(canvas, srcX[side], srcY[row.first], srcX[side + 1], srcY[row.second], dstX[side], dstY[row.first], dstX[side + 1], dstY[row.second])
            }
        }
        // The corners the plate's rounding leaves open.
        val r = min(radius, min(cx, cy))
        if (r > 0) {
            piece(canvas, reach.left, reach.top, reach.left + r, reach.top + r, plate.left, plate.top, plate.left + r, plate.top + r)
            piece(canvas, w - reach.right - r, reach.top, w - reach.right, reach.top + r, plate.right - r, plate.top, plate.right, plate.top + r)
            piece(canvas, reach.left, h - reach.bottom - r, reach.left + r, h - reach.bottom, plate.left, plate.bottom - r, plate.left + r, plate.bottom)
            piece(canvas, w - reach.right - r, h - reach.bottom - r, w - reach.right, h - reach.bottom, plate.right - r, plate.bottom - r, plate.right, plate.bottom)
        }
    }

    private fun piece(canvas: Canvas, sl: Int, st: Int, sr: Int, sb: Int, dl: Int, dt: Int, dr: Int, db: Int) {
        if (sr <= sl || sb <= st || dr <= dl || db <= dt) return
        src.set(sl, st, sr, sb)
        dst.set(dl, dt, dr, db)
        canvas.drawBitmap(bitmap, src, dst, Baked.paint)
    }

    companion object {
        // Pairs of indices into the slice edges: outside, corner, stretch, corner, outside.
        private val COLUMNS = listOf(0 to 1, 1 to 2, 3 to 4, 5 to 6, 6 to 7)
        private val baked = HashMap<String, Shadow>()

        /** The drop [lift] casts in the look [context] wears, around a plate of corner [radius] dp. Main thread. */
        fun of(context: Context, lift: Lift, radius: Float, night: Boolean): Shadow {
            val density = context.resources.displayMetrics.density
            val key = "${lift.name}:$radius:$night:$density"
            return baked.getOrPut(key) { bake(if (night) lift.night else lift.day, radius, density) }
        }

        private fun bake(drops: Array<Drop>, radiusDp: Float, density: Float): Shadow {
            fun px(dp: Float) = dp * density
            val r = px(radiusDp)
            // How far the drops reach past each side of the plate: a CSS blur fades out over its own length.
            var left = 0f
            var top = 0f
            var right = 0f
            var bottom = 0f
            var cornerX = r
            var cornerY = r
            for (drop in drops) {
                val grow = px(drop.blur + drop.spread)
                left = max(left, grow - px(drop.x))
                right = max(right, grow + px(drop.x))
                top = max(top, grow - px(drop.y))
                bottom = max(bottom, grow + px(drop.y))
                // Past this far from a corner, the band along an edge no longer changes: it can stretch.
                cornerX = max(cornerX, r + abs(px(drop.x)) + px(drop.blur))
                cornerY = max(cornerY, r + abs(px(drop.y)) + px(drop.blur))
            }
            val reach = Rect(ceil(left).toInt(), ceil(top).toInt(), ceil(right).toInt(), ceil(bottom).toInt())
            val cx = ceil(cornerX).toInt()
            val cy = ceil(cornerY).toInt()
            val plate = RectF(reach.left.toFloat(), reach.top.toFloat(), (reach.left + 2 * cx + 1).toFloat(), (reach.top + 2 * cy + 1).toFloat())
            val bitmap = createBitmap(reach.left + 2 * cx + 1 + reach.right, reach.top + 2 * cy + 1 + reach.bottom)
            val canvas = Canvas(bitmap)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG)
            val box = RectF()
            for (drop in drops) {
                paint.color = drop.color
                // CSS blurs with a Gaussian of sigma blur / 2; Skia's mask filter takes a radius, sigma = 0.57735 r + 0.5.
                val sigma = px(drop.blur) / 2
                paint.maskFilter = if (sigma > 0.5f) BlurMaskFilter((sigma - 0.5f) / 0.57735f, BlurMaskFilter.Blur.NORMAL) else null
                val spread = px(drop.spread)
                box.set(plate.left - spread + px(drop.x), plate.top - spread + px(drop.y), plate.right + spread + px(drop.x), plate.bottom + spread + px(drop.y))
                val corner = max(0f, r + spread)
                canvas.drawRoundRect(box, corner, corner, paint)
            }
            paint.maskFilter = null
            paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
            canvas.drawRoundRect(plate, r, r, paint)
            return Shadow(bitmap, reach, cx, cy, r.roundToInt())
        }
    }
}

/**
 * Sanctum's room light, the window's ground by night: the canvas with one warm light from the top left, a radial
 * gradient of gold at [near] fading to [far] at 55% and to nothing at 85% (`--ui-room-light`, sized as the approved
 * mock sizes it for a phone, 700 by 560). Drawn once, as the window's background; nothing over it paints the canvas.
 */
class RoomLight(context: Context, @ColorInt private val canvasColor: Int, @ColorInt near: Int, @ColorInt far: Int) : Drawable() {
    private val density = context.resources.displayMetrics.density
    private val light = Paint().apply {
        shader = RadialGradient(0f, 0f, WIDE * density, intArrayOf(near, far, near and 0x00FFFFFF), floatArrayOf(0f, 0.55f, 0.85f), Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply { setScale(1f, TALL / WIDE) })
        }
    }

    override fun draw(canvas: Canvas) {
        canvas.drawColor(canvasColor)
        val reach = 0.85f * WIDE * density
        canvas.drawRect(0f, 0f, min(bounds.right.toFloat(), reach), min(bounds.bottom.toFloat(), reach * TALL / WIDE), light)
    }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.OPAQUE", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = PixelFormat.OPAQUE

    private companion object {
        const val WIDE = 700f
        const val TALL = 560f
    }
}
