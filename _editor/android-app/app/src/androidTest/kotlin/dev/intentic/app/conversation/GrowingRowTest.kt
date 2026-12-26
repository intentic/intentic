package dev.intentic.app.conversation

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View.MeasureSpec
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
            mark("~~~.+?~~~", Spans.BLOCK)
            return spans.toIntArray()
        }

        override fun card(index: Int): String? = null

        override fun pageId(index: Int): String? = null
    }

    @Test
    fun looksAsOneLaidOutAtOnce() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val look = RowLook(context)
            val source = Written(answer)
            val width = look.dp(360f)
            val growing = RowCache(source, look, width).apply { reset(1) }
            val whole = RowCache(source, look, width).apply { reset(1) }
            var kept = 0
            while (source.length < answer.length) {
                source.length = minOf(source.length + 47, answer.length)
                for (cache in listOf(growing, whole)) cache.changed(0, 1)
                val grown = growing.build(0, growing = true)
                val fresh = whole.build(0)
                assertEquals("height at ${source.length}", fresh.height, grown.height)
                assertTrue("drawn at ${source.length}", draw(look, grown, width).sameAs(draw(look, fresh, width)))
                kept = grown.pieces.count { it.settled }
            }
            assertTrue("$kept pieces kept", kept > 6)
            growing.close()
            whole.close()
        }
    }

    private fun draw(look: RowLook, row: Built, width: Int): Bitmap {
        val view = RowView(context, look)
        view.show(row, 0)
        view.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        view.layout(0, 0, view.measuredWidth, view.measuredHeight)
        return Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }
}
