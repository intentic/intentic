package dev.intentic.app.conversation

import android.content.Context
import android.graphics.Rect
import android.view.View
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView

/**
 * The list's layout. Laid out from its end it follows its bottom, but a row growing on screen moves up every line over
 * its last, so while the reader is anywhere else the list asks that the rows stay ([still]); [kept] is called after a
 * layout that did. An answer longer than the screen slid away under who read it from the top. (2026-12-26)
 *
 * It also leaves its place alone for the row a long press made selectable: that row takes focus, and a list scrolls
 * a focused child's whole height on screen, which for a tall row was a jump of hundreds of pixels under the finger
 * (the native inventory's long-press jump).
 */
internal class RowsLayout(context: Context, private val kept: () -> Unit) : LinearLayoutManager(context) {
    init {
        stackFromEnd = true
    }

    // The row the next layout puts where it is now, moved with what comes before it until then, and its distance
    // from the top of the list's own space.
    private var stays = RecyclerView.NO_POSITION
    private var under = 0
    // How far down the words under that top moved within the row, which the row's top makes up for.
    private var slid = 0
    private var stayed = false

    /** Row [index]'s top, its margin counted in; null when it is not laid out. */
    fun topOf(index: Int): Int? = findViewByPosition(index)?.let { getDecoratedTop(it) - (it.layoutParams as RecyclerView.LayoutParams).topMargin }

    /** The next layout puts row [index]'s top at [top]. */
    fun still(index: Int, top: Int) {
        stays = index
        under = top - paddingTop
        slid = 0
    }

    /** Row [index]'s words at the top of the list stand [by] lower in it than they do on screen: should that row stay, they do. */
    fun slide(index: Int, by: Int) {
        if (index == stays) slid = by
    }

    /** The next layout leaves what is on screen where it is, however the rows change, unless a row is to be put somewhere already. */
    fun still() {
        if (stays != RecyclerView.NO_POSITION) return
        val first = findFirstVisibleItemPosition()
        still(first, topOf(first) ?: return)
    }

    override fun onLayoutChildren(recycler: RecyclerView.Recycler, state: RecyclerView.State) {
        val index = stays
        stays = RecyclerView.NO_POSITION
        if (index in 0 until state.itemCount) {
            stayed = true
            super.scrollToPositionWithOffset(index, under - slid)
        }
        super.onLayoutChildren(recycler, state)
    }

    override fun onLayoutCompleted(state: RecyclerView.State) {
        super.onLayoutCompleted(state)
        if (stayed) kept()
        stayed = false
    }

    override fun onItemsAdded(list: RecyclerView, start: Int, count: Int) {
        super.onItemsAdded(list, start, count)
        if (start <= stays) stays += count
    }

    override fun onItemsRemoved(list: RecyclerView, start: Int, count: Int) {
        super.onItemsRemoved(list, start, count)
        if (stays in start until start + count) stays = RecyclerView.NO_POSITION else if (start < stays) stays -= count
    }

    override fun onItemsChanged(list: RecyclerView) {
        super.onItemsChanged(list)
        stays = RecyclerView.NO_POSITION
    }

    override fun scrollVerticallyBy(dy: Int, recycler: RecyclerView.Recycler, state: RecyclerView.State): Int =
        super.scrollVerticallyBy(dy, recycler, state).also { under -= it }

    override fun scrollToPosition(position: Int) {
        stays = RecyclerView.NO_POSITION
        super.scrollToPosition(position)
    }

    override fun scrollToPositionWithOffset(position: Int, offset: Int) {
        stays = RecyclerView.NO_POSITION
        super.scrollToPositionWithOffset(position, offset)
    }

    override fun onRequestChildFocus(parent: RecyclerView, state: RecyclerView.State, child: View, focused: View?): Boolean =
        child is SelectableRow || super.onRequestChildFocus(parent, state, child, focused)

    override fun requestChildRectangleOnScreen(parent: RecyclerView, child: View, rect: Rect, immediate: Boolean, focusedChildVisible: Boolean): Boolean =
        if (child is SelectableRow) false else super.requestChildRectangleOnScreen(parent, child, rect, immediate, focusedChildVisible)
}
