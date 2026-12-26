package dev.intentic.device.ui

import android.app.Activity
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.ArrayAdapter
import android.widget.LinearLayout
import android.widget.ListView
import androidx.appcompat.app.AlertDialog
import dev.intentic.device.R
import dev.intentic.device.tools.InstalledApp

/**
 * Picks one of the phone's apps, narrowed by typing: a phone holds a hundred or more. On one held sideways the keyboard
 * leaves room for the field and an app or two, so the dialog has no name and no Cancel there: the field says what it
 * finds, and Back closes it.
 */
object AppPicker {
    fun show(activity: Activity, ui: Ui, apps: List<InstalledApp>, chosen: (InstalledApp) -> Unit) {
        val low = activity.resources.configuration.screenHeightDp < LOW
        var found = apps
        val names = ArrayAdapter(activity, android.R.layout.simple_list_item_1, ArrayList(found.map { it.label }))
        val list = ListView(activity).apply {
            adapter = names
            divider = null
            // Its rows start 16 in by themselves; the title and the field start 24 in.
            setPadding(ui.dp(8), if (low) 0 else ui.dp(4), ui.dp(8), 0)
            clipToPadding = false
        }
        val none = ui.body(activity.getString(R.string.device_app_none), muted = true).apply {
            setPadding(ui.dp(24), ui.dp(16), ui.dp(24), ui.dp(16))
            visibility = View.GONE
        }
        val field = ui.field(activity.getString(R.string.device_app_find)).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            isSingleLine = true
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) = Unit

                override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) = Unit

                override fun afterTextChanged(text: Editable) {
                    found = matching(apps, text.toString())
                    names.clear()
                    names.addAll(found.map { it.label })
                    none.visibility = if (found.isEmpty()) View.VISIBLE else View.GONE
                }
            })
        }
        val box = ui.column().apply {
            addView(field, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ui.dp(24)
                marginEnd = ui.dp(24)
                topMargin = ui.dp(if (low) 8 else 12)
            })
            addView(none)
            // A height of its own, so the dialog does not jump as the list narrows, and less where there is less.
            addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ui.dp(360), 1f))
        }
        val asked = AlertDialog.Builder(activity).setView(box)
        if (!low) asked.setTitle(R.string.device_app_add).setNegativeButton(R.string.device_cancel, null)
        val dialog = asked.create()
        // Said, since Android slides a dialog under the keyboard instead, and what is found with it.
        @Suppress("DEPRECATION")
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        list.setOnItemClickListener { _, _, index, _ ->
            val app = found.getOrNull(index) ?: return@setOnItemClickListener
            dialog.dismiss()
            chosen(app)
        }
        dialog.show()
    }

    /** A screen this low, in dp, is a phone held sideways. */
    private const val LOW = 480

    /** The apps whose name holds [typed], those that start with it first. */
    fun matching(apps: List<InstalledApp>, typed: String): List<InstalledApp> {
        val wanted = typed.trim()
        if (wanted.isEmpty()) return apps
        return apps.filter { it.label.contains(wanted, ignoreCase = true) }.sortedByDescending { it.label.startsWith(wanted, ignoreCase = true) }
    }
}
