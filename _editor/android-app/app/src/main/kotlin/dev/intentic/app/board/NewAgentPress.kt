package dev.intentic.app.board

import android.annotation.SuppressLint
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * The board's floating "New agent": the accent's plate made opaque, round and lifted (the mock's `.fab`), its drop baked
 * once rather than an elevation. In words, or as its plus alone ([show]), two faces that fade into each other at the
 * same end: nothing is laid out as the list scrolls. One press, one method: the shell's New agent sheet (redesign area 6).
 */
@SuppressLint("ViewConstructor")
class NewAgentPress(private val ui: Ui, private val press: () -> Unit) : FrameLayout(ui.context) {
    private val label = context.getString(R.string.chat_words_new_agent)
    private val words = face(label).apply {
        compoundDrawablePadding = ui.dp(10)
        setPadding(ui.dp(18), 0, ui.dp(22), 0)
    }
    private val plus = face("").apply {
        contentDescription = label
        minWidth = ui.dp(SIDE)
        val inset = (ui.dp(SIDE) - compoundDrawablesRelative[0].bounds.width()) / 2
        setPadding(inset, 0, 0, 0)
        visibility = INVISIBLE
        alpha = 0f
    }
    private var up: View? = words

    init {
        // The plates' drops fall past their own bounds.
        clipChildren = false
        clipToPadding = false
        for (each in listOf(words, plus)) addView(each, LayoutParams(LayoutParams.WRAP_CONTENT, ui.dp(SIDE), Gravity.END))
    }

    private fun face(text: String): TextView =
        ui.text(text, Ui.Type.HEADER.weighted(500), R.color.button_accent_content).apply {
            setCompoundDrawablesRelativeWithIntrinsicBounds(ui.icon(R.drawable.ic_add, R.color.button_accent_content), null, null, null)
            gravity = Gravity.CENTER_VERTICAL
            background = ui.press(ui.floatFace(), Ui.FLOAT_RADIUS)
            isClickable = true
            isFocusable = true
            setOnClickListener { press() }
        }

    /** [on], in words when [wide]; off, gone from sight and from the reach of a finger. */
    fun show(on: Boolean, wide: Boolean) {
        val next = if (!on) null else if (wide) words else plus
        if (next === up) return
        up?.let(::leave)
        next?.let(::enter)
        up = next
    }

    private fun enter(face: View) {
        face.animate().cancel()
        face.visibility = VISIBLE
        face.animate().alpha(1f).setDuration(FADE).withEndAction(null).start()
    }

    private fun leave(face: View) {
        face.animate().cancel()
        face.animate().alpha(0f).setDuration(FADE).withEndAction { face.visibility = INVISIBLE }.start()
    }

    companion object {
        /** Its plus alone, a circle this wide; its words, a pill as tall. */
        const val SIDE = 52
        private const val FADE = 150L
    }
}
