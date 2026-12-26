package dev.intentic.app.conversation

import android.view.View
import android.view.View.MeasureSpec
import android.view.ViewGroup
import androidx.recyclerview.widget.RecyclerView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

/** What a reader up the conversation has on screen stays where it is, however the rows change between two frames. */
@RunWith(AndroidJUnit4::class)
class RowsLayoutTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    // Each row by its name, as tall as it says: the names tell the same row before and after others come.
    private class Heights(val rows: MutableList<Pair<String, Int>>) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        override fun getItemCount() = rows.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(View(parent.context)) {}

        override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
            holder.itemView.tag = rows[position].first
            holder.itemView.layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, rows[position].second)
        }
    }

    private val rows = Heights(MutableList(20) { "row $it" to 300 })
    private lateinit var layout: RowsLayout
    private lateinit var list: RecyclerView

    private fun frame() {
        list.measure(MeasureSpec.makeMeasureSpec(1000, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(1000, MeasureSpec.EXACTLY))
        list.layout(0, 0, 1000, 1000)
    }

    private fun top(name: String) = (0 until list.childCount).map(list::getChildAt).first { it.tag == name }.top

    // The last row grown past the screen, and the reader a little way up in it.
    private fun reading(then: () -> Unit) = InstrumentationRegistry.getInstrumentation().runOnMainSync {
        layout = RowsLayout(context) {}
        list = RecyclerView(context).apply {
            layoutManager = layout
            adapter = rows
            itemAnimator = null
        }
        grow(1_500)
        frame()
        list.scrollBy(0, -700)
        frame()
        assertEquals(200, top("row 19"))
        then()
    }

    private fun grow(to: Int) {
        rows.rows[rows.rows.size - 1] = "row 19" to to
        rows.notifyItemChanged(rows.rows.size - 1)
    }

    @Test
    fun aRowGrowingOnScreenGoesOnDownwards() = reading {
        layout.still()
        grow(1_900)
        frame()
        assertEquals(200, top("row 19"))
    }

    @Test
    fun olderRowsComingInTheSameFrameMoveNothing() = reading {
        layout.still()
        grow(1_900)
        rows.rows.addAll(0, List(50) { "older $it" to 400 })
        rows.notifyItemRangeInserted(0, 50)
        frame()
        assertEquals(200, top("row 19"))
        assertEquals(-100, top("row 18"))
    }

    @Test
    fun rowsTakenAwayAboveMoveNothing() = reading {
        layout.still()
        rows.rows.subList(0, 5).clear()
        rows.notifyItemRangeRemoved(0, 5)
        grow(1_900)
        frame()
        assertEquals(200, top("row 19"))
    }

    @Test
    fun theReadersOwnScrollBeforeTheFrameCounts() = reading {
        layout.still()
        list.scrollBy(0, -100)
        grow(1_900)
        frame()
        assertEquals(300, top("row 19"))
    }

    @Test
    fun aRowIsPutWhereItWasPressed() = reading {
        layout.still(10, 250)
        rows.notifyItemChanged(10)
        frame()
        assertEquals(250, top("row 10"))
    }

    @Test
    fun goingToARowIsNotUndone() = reading {
        layout.still()
        layout.scrollToPositionWithOffset(3, 0)
        frame()
        assertEquals(0, top("row 3"))
    }
}
