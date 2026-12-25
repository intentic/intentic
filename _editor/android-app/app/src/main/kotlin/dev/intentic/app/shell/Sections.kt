package dev.intentic.app.shell

import android.content.Context
import android.content.SharedPreferences
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import androidx.annotation.ColorInt
import androidx.core.graphics.PathParser
import androidx.core.graphics.withSave
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** A place a view adds to a sandbox, as the page tells it (`NativeSection`, nativeApp.ts): its page, name, icon, and what waits there. */
@Serializable
data class Section(
    val path: String,
    val label: String,
    val glyph: Glyph? = null,
    val count: Int = 0,
    val tone: String? = null,
    val says: String? = null,
) {
    /** The icon as the web draws it: paths on a 24-unit box, [outline] stroked and [solid] filled. */
    @Serializable
    data class Glyph(val outline: String = "", val solid: String = "")

    /** What stays true with nobody looking: what waits there is only the page's to say, while it stands on the sandbox. */
    val door: Section get() = copy(count = 0, tone = null, says = null)
}

/**
 * The places views add to each sandbox (Asks, the Inbox, Automations, an extension's own), which More lists: only the
 * page knows them (`nativeSections.ts`), and it says them once its extensions have loaded, so each sandbox's are kept,
 * without their counts, for a More opened before that. Main thread only.
 */
object Sections {
    private const val PREFS = "sections"
    private val json = Json { ignoreUnknownKeys = true }
    private var prefs: SharedPreferences? = null
    private val known = HashMap<String, List<Section>>()
    private val watchers = LinkedHashSet<() -> Unit>()

    /** The sandbox the page stood on when it last said its places: the only one whose counts are true. */
    var spoken: String? = null
        private set

    fun load(context: Context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    fun of(sandbox: String): List<Section> = known.getOrPut(sandbox) { prefs?.getString(sandbox, null)?.let(::read).orEmpty() }

    /** What the page posts and what is kept alike; empty for words that are neither. */
    fun read(text: String): List<Section> =
        try {
            json.decodeFromString<List<Section>>(text)
        } catch (error: IllegalArgumentException) {
            emptyList()
        }

    fun heard(sandbox: String, sections: List<Section>) {
        val before = of(sandbox)
        spoken?.takeIf { it != sandbox }?.let { left -> known[left] = of(left).map(Section::door) }
        val moved = spoken != sandbox
        spoken = sandbox
        known[sandbox] = sections
        val doors = sections.map(Section::door)
        if (doors != before.map(Section::door)) prefs?.edit()?.putString(sandbox, json.encodeToString(doors))?.apply()
        if (moved || sections != before) tell()
    }

    /** Signed out: the next person's sandboxes are not these. */
    fun forget() {
        known.clear()
        spoken = null
        prefs?.edit()?.clear()?.apply()
        tell()
    }

    /** Calls [changed] after each change, until the answer is called. */
    fun observe(changed: () -> Unit): () -> Unit {
        watchers.add(changed)
        return { watchers.remove(changed) }
    }

    private fun tell() = watchers.toList().forEach { it() }
}

/** An icon the page sent as its paths, in [color]. */
class SectionGlyph(glyph: Section.Glyph, @ColorInt color: Int) : Drawable() {
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        this.color = color
        style = Paint.Style.STROKE
        strokeWidth = 2f
        strokeCap = Paint.Cap.SQUARE
        strokeJoin = Paint.Join.MITER
        strokeMiter = 2f
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
    private val outline = path(glyph.outline)
    private val solid = path(glyph.solid)

    override fun draw(canvas: Canvas) = canvas.withSave {
        translate(bounds.left.toFloat(), bounds.top.toFloat())
        scale(bounds.width() / BOX, bounds.height() / BOX)
        drawPath(outline, stroke)
        drawPath(solid, fill)
    }

    // The page ships ahead of the app: a drawing this reader cannot follow is an empty one, not a crash.
    private fun path(data: String): Path =
        try {
            PathParser.createPathFromPathData(data)
        } catch (error: RuntimeException) {
            Path()
        }

    override fun setAlpha(alpha: Int) = Unit

    override fun setColorFilter(colorFilter: ColorFilter?) = Unit

    @Deprecated("Deprecated in Java", ReplaceWith("PixelFormat.TRANSLUCENT", "android.graphics.PixelFormat"))
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

    private companion object {
        const val BOX = 24f
    }
}
