package dev.intentic.app.conversation

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * A sheet up from the bottom, as the web's phone menus are: a grabber, an optional heading, then rows of an icon, a
 * label and a line of hint under it. A plain Dialog, as the sandbox switcher's, so no Material theme comes with it.
 */
class Sheet(private val activity: Activity, heading: CharSequence?) {
    val ui = Ui(activity)
    private val dialog = Dialog(activity)
    val list: LinearLayout = ui.column().apply { setPadding(0, ui.dp(8), 0, ui.dp(24)) }

    init {
        list.addView(View(activity).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            background = ui.surface(R.color.line_strong, radius = 2)
            layoutParams = LinearLayout.LayoutParams(ui.dp(36), ui.dp(4)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = ui.dp(8)
            }
        })
        heading?.let { list.addView(heading(it)) }
    }

    /** A heading row, a heading to TalkBack. */
    fun heading(text: CharSequence): TextView =
        ui.text(text, 15f, 600, R.color.content).apply {
            setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(8))
            ViewCompat.setAccessibilityHeading(this, true)
        }

    /** A small label over a group of rows, as the web's "Notify me". */
    fun section(text: CharSequence) {
        list.addView(ui.text(text, 12f, 500, R.color.subtle).apply {
            setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(4))
            ViewCompat.setAccessibilityHeading(this, true)
        })
    }

    /**
     * A row: one TalkBack stop that reads its label and hint. [checked] marks one of a group's answers (a tick in place
     * of its icon, said as checked); [enabled] false greys it and ignores presses, as the web's disabled rows.
     */
    fun row(
        icon: Int?,
        label: CharSequence,
        hint: CharSequence? = null,
        @ColorRes tint: Int = R.color.subtle,
        @ColorRes ink: Int = R.color.content,
        checked: Boolean? = null,
        enabled: Boolean = true,
        mono: Boolean = false,
        onClick: (Row) -> Unit,
    ): Row {
        val mark = ImageView(activity).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(20), ui.dp(20)).apply {
                marginEnd = ui.dp(14)
                topMargin = ui.dp(1)
            }
        }
        val title = ui.text(label, 16f, 400, ink)
        val under = (if (mono) ui.mono(hint ?: "") else ui.text(hint ?: "", 13f, 400, R.color.subtle)).apply {
            visibility = if (hint == null) View.GONE else View.VISIBLE
            setTextColor(ui.color(R.color.subtle))
            // A hint that changes while the sheet is up (a two-step press) is said as it changes.
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val words = ui.column(title, under).apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
        val view = ui.row(mark, words).apply {
            gravity = Gravity.TOP
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(12))
            background = ui.ripple()
            isClickable = true
            isFocusable = true
        }
        val row = Row(view, mark, title, under, icon, tint)
        row.checked = checked
        row.enabled = enabled
        view.setOnClickListener { if (row.enabled) onClick(row) }
        list.addView(view)
        return row
    }

    /** A view of the caller's own, in the list. */
    fun add(view: View) = list.addView(view)

    fun show() {
        list.background = GradientDrawable().apply {
            setColor(ui.color(R.color.overlay))
            val radius = ui.dp(16).toFloat()
            cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
        }
        dialog.setContentView(ScrollView(activity).apply { addView(list) })
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setGravity(Gravity.BOTTOM)
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            setWindowAnimations(android.R.style.Animation_InputMethod)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            @Suppress("DEPRECATION")
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        dialog.show()
    }

    fun dismiss() = dialog.dismiss()

    fun onDismiss(then: () -> Unit) = dialog.setOnDismissListener { then() }

    /** One row of a sheet, whose words and state can change while the sheet is up (a two-step press). */
    inner class Row(
        val view: LinearLayout,
        private val mark: ImageView,
        val title: TextView,
        private val under: TextView,
        private val icon: Int?,
        @ColorRes private val tint: Int,
    ) {
        var hint: CharSequence?
            get() = under.text.takeIf { under.visibility == View.VISIBLE }
            set(value) {
                under.text = value
                under.visibility = if (value == null) View.GONE else View.VISIBLE
            }

        var checked: Boolean? = null
            set(value) {
                field = value
                val drawable = if (value == true) R.drawable.ic_check else icon
                mark.setImageDrawable(drawable?.let { ui.icon(it, if (value == true) R.color.link else tint) })
                mark.visibility = if (drawable == null) View.INVISIBLE else View.VISIBLE
                if (value != null) title.setTextColor(ui.color(if (value) R.color.link else R.color.content))
                ViewCompat.setAccessibilityDelegate(view, object : AccessibilityDelegateCompat() {
                    // isChecked's replacement, setChecked(int), is API 36.
                    @Suppress("DEPRECATION")
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = android.widget.Button::class.java.name
                        if (value != null) {
                            info.isCheckable = true
                        info.isChecked = value
                        }
                    }
                })
            }

        var enabled: Boolean = true
            set(value) {
                field = value
                view.alpha = if (value) 1f else 0.4f
                view.isEnabled = value
            }
    }
}
