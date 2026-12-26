package dev.intentic.device.ui

import android.content.Context
import android.graphics.Rect
import android.view.View
import android.widget.EditText
import android.widget.ScrollView

/**
 * A screen that scrolls to the whole field being typed in, where the platform's scrolls to its caret's line alone: with a
 * phone held sideways the keyboard cut the field's foot off (2026-12-26).
 */
open class FieldScroll(context: Context) : ScrollView(context) {
    /** What is pressed once [field] is filled in, below it: shown with it where there is room for both. */
    protected open fun under(field: EditText): View? = null

    override fun computeScrollDeltaToGetChildRectOnScreen(rect: Rect): Int {
        val field = findFocus() as? EditText ?: return super.computeScrollDeltaToGetChildRectOnScreen(rect)
        val whole = placeOf(field)
        val both = under(field)?.let { Rect(whole).apply { union(placeOf(it)) } } ?: whole
        val room = height - paddingTop - paddingBottom
        // A field taller than the room, a long text's, is left to its caret.
        return super.computeScrollDeltaToGetChildRectOnScreen(if (both.height() <= room) both else if (whole.height() <= room) whole else rect)
    }

    private fun placeOf(view: View) = Rect().also {
        view.getDrawingRect(it)
        offsetDescendantRectToMyCoords(view, it)
    }
}
