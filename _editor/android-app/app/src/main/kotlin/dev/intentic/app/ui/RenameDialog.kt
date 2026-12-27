package dev.intentic.app.ui

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.text.InputFilter
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.widget.doAfterTextChanged
import dev.intentic.app.R

/**
 * An agent's new title, asked over the screen with [title] in the field and the keyboard up; [named] hears what was saved,
 * unless it is empty or what it was.
 *
 * It looks as every question here does, but its name and its presses are its own rather than the platform's: on a phone held
 * sideways the keyboard leaves it a hand's breadth, where the platform's kept their places and the field between them was cut
 * in half. There the presses stand beside the field, and the name, which the field and Save say too, goes.
 */
internal fun askTitle(activity: Activity, title: String, named: (String) -> Unit) =
    askName(activity, title, R.string.ui_action_rename, R.string.agents_words_agent_title, R.string.ui_action_save) {
        if (it.isNotEmpty() && it != title) named(it)
    }

/** Keep the keyboard down until the reader chooses to change the suggested shortcut name. */
internal fun askShortcutName(activity: Activity, title: String, icon: Bitmap, named: (String) -> Unit) =
    askName(activity, title, R.string.shell_mobile_menu_pin_sandbox, R.string.shell_mobile_menu_shortcut_name, R.string.ui_action_next, icon, named)

private fun askName(activity: Activity, title: String, heading: Int, hint: Int, action: Int, icon: Bitmap? = null, named: (String) -> Unit) {
    val ui = Ui(activity)
    val name = TextView(activity, null, 0, R.style.Intentic_Dialog_Title).apply {
        setText(heading)
        if (icon != null) maxLines = 3
        setPadding(ui.dp(4), 0, ui.dp(4), ui.dp(8))
        ViewCompat.setAccessibilityHeading(this, true)
    }
    val field = ui.field(activity.getString(hint)).apply {
        filters = arrayOf(InputFilter.LengthFilter(LONGEST))
        setText(title)
        setSelection(text.length)
    }
    val cancel = Button(activity, null, 0, R.style.Intentic_Dialog_Press_Quiet).apply { setText(R.string.ui_action_cancel) }
    val save = Button(activity, null, 0, R.style.Intentic_Dialog_Press).apply { setText(action) }
    if (icon != null) {
        val logo = BitmapDrawable(activity.resources, icon).apply { setBounds(0, 0, ui.dp(28), ui.dp(28)) }
        field.setCompoundDrawablesRelative(logo, null, null, null)
        field.compoundDrawablePadding = ui.dp(10)
        fun validate() {
            save.isEnabled = field.text.isNotBlank()
            save.alpha = if (save.isEnabled) 1f else 0.4f
        }
        validate()
        field.doAfterTextChanged { validate() }
    }
    // Keep each button label whole when larger text or a translation needs more than one row.
    val presses = object : LinearLayout(activity) {
        private val together = listOf(cancel, save).sumOf { it.measure(0, 0); it.measuredWidth }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val fits = MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED || together <= MeasureSpec.getSize(widthMeasureSpec)
            orientation = if (fits) HORIZONTAL else VERTICAL
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        }
    }.apply {
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
        addView(cancel)
        addView(save)
    }
    val content = Asked(ui, name, field, presses)
    val dialog = AlertDialog.Builder(activity).setView(content.view).create()
    cancel.setOnClickListener { dialog.dismiss() }
    save.setOnClickListener {
        dialog.dismiss()
        named(field.text.toString().trim())
    }
    dialog.window?.apply {
        setTitle(activity.getString(heading))
        // Said, since Android slides a window with nothing in it to scroll under the keyboard instead.
        val keyboard = if (icon == null) WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE else WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN
        @Suppress("DEPRECATION")
        setSoftInputMode(keyboard or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
    }
    dialog.showOverSandbox(activity)
    if (icon == null) field.requestFocus()
}

/** The dialog's [name] over its [field] over its [presses], or with no height left the last two on one line. */
private class Asked(private val ui: Ui, private val name: View, private val field: EditText, private val presses: View) {
    private val line = LinearLayout(ui.context).apply {
        gravity = Gravity.CENTER_VERTICAL
        addView(field)
        addView(presses)
    }
    private var low: Boolean? = null
    val view = LowColumn(ui, writing = LowColumn.IN_A_FIELD, least = ROOM, low = ::lay).apply {
        addView(name)
        addView(line)
        lay(false)
    }

    private fun lay(now: Boolean) {
        if (low == now) return
        low = now
        name.visibility = if (now) View.GONE else View.VISIBLE
        line.orientation = if (now) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
        field.layoutParams = (if (now) LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f) else LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)).apply { marginEnd = ui.dp(if (now) 0 else 8) }
        presses.layoutParams = LinearLayout.LayoutParams(if (now) WRAP_CONTENT else MATCH_PARENT, WRAP_CONTENT).apply { if (!now) topMargin = ui.dp(4) }
        // The presses' own room reaches past the field's end, as the platform's do.
        (name.parent as View).setPaddingRelative(ui.dp(20), ui.dp(if (now) 8 else 18), ui.dp(12), ui.dp(if (now) 8 else 4))
    }

    private companion object {
        /** All of it one under another, in dp. */
        const val ROOM = 170
    }
}

private const val LONGEST = 80
