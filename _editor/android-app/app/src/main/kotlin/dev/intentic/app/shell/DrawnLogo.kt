package dev.intentic.app.shell

import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Log
import androidx.core.graphics.createBitmap
import com.caverock.androidsvg.SVG
import com.caverock.androidsvg.SVGParseException
import kotlin.math.roundToInt

/**
 * An uploaded SVG logo as the web's `<img>` shows it: whole and in its own proportions, [px] along its longer side, in
 * the [night] look's colours where it has its own for each. Null for one that cannot be drawn, which leaves the letter.
 */
internal fun drawnLogo(svg: String, px: Int, night: Boolean): Bitmap? {
    // A file can declare text that repeats itself past what the phone holds; no logo needs any.
    if ("<!ENTITY" in svg) return null
    return try {
        val drawing = SVG.getFromString(inLook(svg, night))
        // Its own size, where it has no viewBox, is what its paths are measured in.
        if (drawing.documentViewBox == null && drawing.documentWidth > 0 && drawing.documentHeight > 0) {
            drawing.setDocumentViewBox(0f, 0f, drawing.documentWidth, drawing.documentHeight)
        }
        val ratio = drawing.documentAspectRatio.takeIf { it > 0f } ?: 1f
        val width = if (ratio >= 1f) px else (px * ratio).roundToInt().coerceAtLeast(1)
        val height = if (ratio <= 1f) px else (px / ratio).roundToInt().coerceAtLeast(1)
        drawing.setDocumentWidth("100%")
        drawing.setDocumentHeight("100%")
        createBitmap(width, height).also { drawing.renderToCanvas(Canvas(it)) }
    } catch (error: SVGParseException) {
        unread(error)
    } catch (error: RuntimeException) {
        unread(error)
    }
}

private fun unread(error: Exception): Bitmap? {
    Log.w("SandboxLogo", "an uploaded SVG logo could not be drawn", error)
    return null
}

/**
 * [svg] with its `@media` rules settled: those for this look, or for any screen, kept as plain rules, the rest left out.
 * AndroidSVG knows no `prefers-color-scheme`, and reads no further in a style once it meets one.
 */
internal fun inLook(svg: String, night: Boolean): String {
    val settled = StringBuilder(svg.length)
    var at = 0
    while (true) {
        val rule = svg.indexOf(MEDIA, at)
        val open = if (rule < 0) -1 else svg.indexOf('{', rule)
        val close = if (open < 0) -1 else closing(svg, open)
        if (close < 0) return settled.append(svg, at, svg.length).toString()
        settled.append(svg, at, rule)
        if (holds(svg.substring(rule + MEDIA.length, open), night)) settled.append(svg, open + 1, close)
        at = close + 1
    }
}

private fun holds(query: String, night: Boolean): Boolean {
    val scheme = SCHEME.find(query) ?: return query.trim().lowercase() in SCREENS
    return (scheme.groupValues[1].lowercase() == "dark") == night
}

private fun closing(text: String, open: Int): Int {
    var depth = 0
    for (at in open until text.length) {
        if (text[at] == '{') depth++
        if (text[at] == '}' && --depth == 0) return at
    }
    return -1
}

private const val MEDIA = "@media"
private val SCHEME = Regex("""prefers-color-scheme\s*:\s*(dark|light)""", RegexOption.IGNORE_CASE)
private val SCREENS = setOf("all", "screen", "only screen")
