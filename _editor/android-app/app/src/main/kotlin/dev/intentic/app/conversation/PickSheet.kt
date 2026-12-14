package dev.intentic.app.conversation

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * A sheet up from the bottom with a title and rows: what the web's composer opens as a ResponsiveOverlay on a phone.
 * A plain Dialog, as the sandbox switcher's, so no Material theme comes with it. Its rows are drawn again whole by
 * [fill], so a search or a read that lands redraws the list without the sheet closing.
 */
class PickSheet(private val activity: Activity, private val ui: Ui, title: CharSequence) {
    private val dialog = Dialog(activity)
    private val list = ui.column()
    private val top = ui.column(ui.text(title, 15f, 600, R.color.content).apply {
        setPadding(ui.dp(20), ui.dp(20), ui.dp(20), ui.dp(8))
        ViewCompat.setAccessibilityHeading(this, true)
    })
    private var search: EditText? = null
    private var filler: (PickSheet) -> Unit = {}

    /** What the search field holds, lowercased and trimmed; empty without one. */
    val query: String get() = search?.text?.toString()?.trim()?.lowercase().orEmpty()

    /** A search field under the title, which redraws the rows as it changes. */
    fun searchable(hint: CharSequence): PickSheet {
        val field = ui.field(hint).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginStart = ui.dp(16)
                marginEnd = ui.dp(16)
                bottomMargin = ui.dp(8)
            }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) = refill()
            })
        }
        search = field
        top.addView(field)
        return this
    }

    /** Draws the rows with [fill], now and whenever [refill] is called. */
    fun fill(fill: (PickSheet) -> Unit): PickSheet {
        filler = fill
        refill()
        return this
    }

    fun refill() {
        list.removeAllViews()
        filler(this)
    }

    fun show() {
        val frame = ui.column(top, ScrollView(activity).apply {
            isFillViewport = false
            addView(list.apply { setPadding(0, 0, 0, ui.dp(24)) })
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        }).apply {
            background = GradientDrawable().apply {
                setColor(ui.color(R.color.overlay))
                val radius = ui.dp(16).toFloat()
                cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
            }
        }
        // At most most of the screen: a long model list scrolls inside the sheet, under its title and search.
        val tallest = (activity.resources.displayMetrics.heightPixels * 0.85f).toInt()
        dialog.setContentView(object : FrameLayout(activity) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(tallest, MeasureSpec.AT_MOST))
            }
        }.apply { addView(frame, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT)) })
        frame.layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT)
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

    /** A group's name over the rows that follow it. */
    fun section(label: CharSequence, trailing: CharSequence? = null) {
        val name = ui.text(label, 13f, 600, R.color.muted).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            ViewCompat.setAccessibilityHeading(this, true)
        }
        val row = ui.row(name).apply { setPadding(ui.dp(20), ui.dp(14), ui.dp(20), ui.dp(4)) }
        trailing?.let { row.addView(ui.text(it, 12f, 400, R.color.subtle)) }
        list.addView(row)
    }

    /** A line of muted words: an empty list's, a loading one's, a failure's. */
    fun note(words: CharSequence, danger: Boolean = false) {
        list.addView(ui.text(words, 14f, 400, if (danger) R.color.danger else R.color.muted).apply {
            setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(12))
        })
    }

    /**
     * One choice: an icon, its name and a line under it, its value or a tick at the end. One stop for TalkBack, read
     * as its name, line and value. A disabled row says why in its line.
     */
    fun row(
        label: CharSequence,
        note: CharSequence? = null,
        icon: Int? = null,
        value: CharSequence? = null,
        checked: Boolean = false,
        enabled: Boolean = true,
        trailingIcons: List<Int> = emptyList(),
        onClick: () -> Unit,
    ): View {
        val texts = ui.column(ui.text(label, 16f, if (checked) 600 else 400, if (enabled) (if (checked) R.color.accent else R.color.content) else R.color.subtle).apply {
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
        }).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        note?.let {
            texts.addView(ui.text(it, 13f, 400, R.color.muted).apply {
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
            })
        }
        val row = ui.row().apply {
            minimumHeight = ui.dp(56)
            setPadding(ui.dp(20), ui.dp(8), ui.dp(16), ui.dp(8))
            background = ui.ripple()
            isEnabled = enabled
            isClickable = enabled
            isFocusable = true
            setOnClickListener { onClick() }
            contentDescription = listOfNotNull(label, note, value).joinToString(", ")
        }
        icon?.let { row.addView(glyph(it, if (checked) R.color.accent else R.color.muted).apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = ui.dp(14) }) }
        row.addView(texts)
        trailingIcons.forEach { row.addView(glyph(it, R.color.subtle).apply { (layoutParams as LinearLayout.LayoutParams).marginStart = ui.dp(6) }) }
        value?.let {
            row.addView(ui.text(it, 13f, 400, R.color.muted).apply {
                maxLines = 1
                setPadding(ui.dp(8), 0, 0, 0)
            })
        }
        if (checked) row.addView(glyph(R.drawable.ic_check, R.color.accent).apply { (layoutParams as LinearLayout.LayoutParams).marginStart = ui.dp(8) })
        row.descendants().forEach { it.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        // TalkBack says "selected" for the ticked one.
        row.isSelected = checked
        list.addView(row)
        return row
    }

    /** A row of its own make: a field, a grid of times. */
    fun custom(view: View) = list.addView(view)

    private fun glyph(drawable: Int, tint: Int): ImageView =
        ImageView(activity).apply {
            setImageDrawable(ui.icon(drawable, tint))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(20), ui.dp(20))
        }

    private fun View.descendants(): List<View> =
        if (this is ViewGroup) (0 until childCount).flatMap { listOf(getChildAt(it)) + getChildAt(it).descendants() } else emptyList()
}
