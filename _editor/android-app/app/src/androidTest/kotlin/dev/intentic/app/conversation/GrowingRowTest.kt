package dev.intentic.app.conversation

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.HardwareRenderer
import android.graphics.PixelFormat
import android.graphics.RenderNode
import android.hardware.HardwareBuffer
import android.media.ImageReader
import android.os.Build
import android.view.View.MeasureSpec
import androidx.annotation.RequiresApi
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.intentic.app.core.Spans
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A row still being written is laid out in pieces it keeps from one version to the next (Growth). It must look, at every
 * length, exactly as the row does laid out at once: the reader sees one turn into the other when the answer ends.
 */
@RunWith(AndroidJUnit4::class)
class GrowingRowTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private val paragraph = "The purge job takes rows older than thirty days, reads `deleted_at` from each and removes them for good."
    private val answer = buildString {
        repeat(3) { round ->
            append("Reading the handler first, since the route and the job have to agree on what a **deleted user** is.\n\n")
            repeat(3) { append("$paragraph\n\n") }
            append("• `liveUsers()` now filters on `deleted_at`, so every read path skips a retired row.\n• The purge job takes rows older than **30 days** and removes them for good.\n\n")
            append("> A quote that runs over two lines of the phone, so that its bar is drawn beside both of them and beside no other.\n> And its second paragraph, which the cut may fall before.\n\n")
            append("~~~export const purge$round = (before: Date) => db.delete(users).where(lt(users.deletedAt, before));\nawait purge$round(new Date());~~~\n\n")
        }
        append("Next I run the tests.")
    }

    // One block of code too long for the screen, a line in it longer than the screen is wide, and words after it.
    private val code = buildString {
        append("The whole migration:\n\n~~~")
        repeat(60) { append("const step$it = await run(migration[$it]); // ${"and on ".repeat(it % 23)}\n") }
        append("done();~~~\n\nThat is all of it.")
    }

    // The row at [length], marked the way the core marks one: only what is whole by then.
    private class Written(val answer: String) : RowSource {
        var length = 0

        override fun row(index: Int, out: Array<String?>): IntArray {
            val text = answer.substring(0, length)
            out[0] = text
            val spans = arrayListOf(Spans.VIEW_ASSISTANT)
            fun mark(pattern: String, kind: Int) = Regex(pattern, RegexOption.DOT_MATCHES_ALL).findAll(text).forEach {
                spans += listOf(it.range.first, it.range.last + 1, kind, 0)
            }
            mark("""\*\*[^*]+\*\*""", Spans.BOLD)
            mark("`[^`]+`", Spans.CODE)
            mark("(?<=^|\n)> [^\n]+(\n> [^\n]+)?", Spans.QUOTE)
            // Open until its end is written, as a fence is; its colours come before it.
            mark("const|await", Spans.SYNTAX)
            mark("""~~~.+?(~~~|\z)""", Spans.BLOCK)
            return spans.toIntArray()
        }

        override fun card(index: Int): String? = null

        override fun pageId(index: Int): String? = null
    }

    @Test
    fun looksAsOneLaidOutAtOnce() = grows(answer, step = 47, keeps = 6)

    @Test
    fun aLongCodeBlockLooksAsOneLaidOutAtOnce() = grows(code, step = 131, keeps = 15)

    // The answer written [step] characters at a time: every version looks as it would laid out at once, in software and, every
    // tenth and the last, as the phone draws it, from what is recorded once. At its end more than [keeps] pieces were kept.
    private fun grows(answer: String, step: Int, keeps: Int) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val look = RowLook(context)
            val source = Written(answer)
            val width = look.dp(360f)
            val growing = RowCache(source, look, width).apply { reset(1) }
            val whole = RowCache(source, look, width).apply { reset(1) }
            val onScreen = RowView(context, look)
            var kept = 0
            var version = 0
            while (source.length < answer.length) {
                source.length = minOf(source.length + step, answer.length)
                for (cache in listOf(growing, whole)) cache.changed(0, 1)
                val grown = growing.build(0, growing = true)
                val fresh = whole.build(0)
                assertEquals("height at ${source.length}", fresh.height, grown.height)
                assertTrue("drawn at ${source.length}", draw(look, grown, width).sameAs(draw(look, fresh, width)))
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && (version++ % 10 == 0 || source.length == answer.length)) {
                    val one = shown(onScreen, grown, width)
                    val other = shown(RowView(context, look), fresh, width)
                    assertTrue("on the phone at ${source.length}", one.sameAs(other))
                }
                kept = grown.pieces.count { it.settled }
            }
            assertTrue("$kept pieces kept", kept > keeps)
            growing.close()
            whole.close()
        }
    }

    private fun draw(look: RowLook, row: Built, width: Int): Bitmap {
        val view = laid(RowView(context, look), row, width)
        return Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }

    private fun laid(view: RowView, row: Built, width: Int): RowView {
        view.show(row, 0)
        view.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        view.layout(0, 0, view.measuredWidth, view.measuredHeight)
        return view
    }

    // The row's foot as the phone's own renderer draws it, which is where it grows.
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun shown(view: RowView, row: Built, width: Int): Bitmap {
        laid(view, row, width)
        val height = minOf(view.height, SCREEN)
        ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 1, HardwareBuffer.USAGE_GPU_COLOR_OUTPUT or HardwareBuffer.USAGE_GPU_SAMPLED_IMAGE).use { reader ->
            val screen = RenderNode("screen").apply { setPosition(0, 0, width, height) }
            val renderer = HardwareRenderer().apply {
                setContentRoot(screen)
                setSurface(reader.surface)
            }
            try {
                val canvas = screen.beginRecording()
                canvas.drawColor(Color.WHITE)
                canvas.translate(0f, (height - view.height).toFloat())
                view.draw(canvas)
                screen.endRecording()
                renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw()
                return reader.acquireNextImage().use { image ->
                    val buffer = requireNotNull(image.hardwareBuffer)
                    buffer.use { requireNotNull(Bitmap.wrapHardwareBuffer(it, ColorSpace.get(ColorSpace.Named.SRGB))).copy(Bitmap.Config.ARGB_8888, false) }
                }
            } finally {
                renderer.destroy()
            }
        }
    }

    private companion object {
        /** More than a phone shows of one row. */
        const val SCREEN = 2400
    }
}
