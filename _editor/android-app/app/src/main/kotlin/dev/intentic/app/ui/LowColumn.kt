package dev.intentic.app.ui

import android.annotation.SuppressLint
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout

/**
 * A column whose holder is told, before it is measured, when what is left of its height is [low] while the person writes in
 * it: a phone held sideways with its keyboard up leaves a hand's breadth, where a box, the presses beside it and what it
 * answers no longer all stand one over the other. What is not needed for writing gives its place up until the keyboard goes.
 */
@SuppressLint("ViewConstructor")
class LowColumn(ui: Ui, private val writing: (View) -> Boolean, least: Int = LEAST, private val low: (Boolean) -> Unit) : LinearLayout(ui.context) {
    private val least = ui.dp(least)

    init {
        orientation = VERTICAL
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val short = MeasureSpec.getMode(heightMeasureSpec) != MeasureSpec.UNSPECIFIED && MeasureSpec.getSize(heightMeasureSpec) < least
        low(short && writing(this))
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    companion object {
        /** A bar, a few lines of words and a box over its presses, in dp: a phone held upright has more left over any keyboard. */
        const val LEAST = 280

        /** The person has the caret in a field somewhere in it. */
        val IN_A_FIELD: (View) -> Boolean = { it.findFocus() is EditText }
    }
}
