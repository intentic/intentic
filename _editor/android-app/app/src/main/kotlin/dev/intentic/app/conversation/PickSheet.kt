package dev.intentic.app.conversation

import android.app.Activity
import android.app.Dialog
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import dev.intentic.app.R
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.SheetFrame
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox

/**
 * A sheet up from the bottom with a title and rows: what the web's composer opens as a ResponsiveOverlay on a phone.
 * A plain Dialog, as the sandbox switcher's, so no Material theme comes with it. Its rows are drawn again whole by
 * [fill], so a search or a read that lands redraws the list without the sheet closing.
 */
class PickSheet(private val activity: Activity, private val ui: Ui, title: CharSequence) {
    private val dialog = Dialog(activity)
    // The picked row's drop falls past its own bounds.
    private val list = ui.column().apply { clipChildren = false }
    private val name = ui.text(title, Ui.Type.HEADER).apply {
        setPadding(ui.dp(20), ui.dp(8), ui.dp(20), ui.dp(8))
        ViewCompat.setAccessibilityHeading(this, true)
        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    private val heading = ui.row(name)
    private val top = ui.column(ui.handle(), heading)
    private val scroll = ScrollView(activity)
    private var search: EditText? = null
    private var filler: (PickSheet) -> Unit = {}

    /** What the search field holds, lowercased and trimmed; empty without one. */
    val query: String get() = typed.lowercase()

    /** What is in the search box as it was typed. */
    val typed: String get() = search?.text?.toString()?.trim().orEmpty()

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

    /** A press at the end of the title's line. */
    fun beside(view: View): PickSheet {
        heading.addView(view)
        heading.setPadding(0, 0, ui.dp(8), 0)
        return this
    }

    /** What stays under the title while the rows scroll. */
    fun head(view: View): PickSheet {
        top.addView(view)
        return this
    }

    /** The search field up with the keyboard, or put away and emptied. */
    fun search(on: Boolean) {
        val field = search ?: return
        field.visibility = if (on) View.VISIBLE else View.GONE
        if (on) {
            field.requestFocus()
            field.post { WindowCompat.getInsetsController(dialog.window ?: return@post, field).show(WindowInsetsCompat.Type.ime()) }
        } else {
            if (field.text.isNotEmpty()) field.text.clear()
            activity.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(field.windowToken, 0)
        }
    }

    /** Called once the sheet is gone, however it was shut. */
    fun gone(then: () -> Unit): PickSheet {
        dialog.setOnDismissListener { then() }
        return this
    }

    /** No lower than it stands now, however few rows come next: what is pressed over them stays under the finger. */
    fun steady(on: Boolean = true) {
        list.minimumHeight = if (on) maxOf(list.minimumHeight, scroll.height) else 0
    }

    /** The rows from their first, or with [view], one of them, at the top. */
    fun scrollTo(view: View? = null) = scroll.post { scroll.scrollTo(0, view?.top ?: 0) }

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
        // Searched on a phone held sideways, its name gives its line to what is found.
        val frame = LowColumn(ui, writing = LowColumn.IN_A_FIELD) { heading.visibility = if (it) View.GONE else View.VISIBLE }.apply {
            addView(this@PickSheet.top)
            addView(scroll.apply {
                isFillViewport = false
                addView(list.apply { setPadding(0, 0, 0, ui.dp(24)) })
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
            })
            background = ui.sheetFace()
        }
        // A long model list scrolls inside the sheet, under its title and search. (2026-12-25) Held to a share of the
        // screen alone, its last rows lay under the keyboard, and off the screen once the phone was turned.
        dialog.setContentView(SheetFrame(activity, 0.85f, shut = dialog::dismiss).apply { addView(frame, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT)) })
        frame.layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT)
        dialog.window?.apply {
            ui.sheetWindow(this, frame)
            @Suppress("DEPRECATION")
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        dialog.showOverSandbox(activity)
    }

    fun dismiss() = dialog.dismiss()

    /** A group's name over the rows that follow it. */
    fun section(label: CharSequence, trailing: CharSequence? = null) {
        val name = ui.text(label, Ui.Type.LABEL, R.color.muted).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            ViewCompat.setAccessibilityHeading(this, true)
        }
        val row = ui.row(name).apply { setPadding(ui.dp(20), ui.dp(14), ui.dp(20), ui.dp(4)) }
        trailing?.let { row.addView(ui.text(it, Ui.Type.META, R.color.subtle)) }
        list.addView(row)
    }

    /** A line of muted words: an empty list's, a loading one's, a failure's. */
    fun note(words: CharSequence, danger: Boolean = false) {
        list.addView(ui.text(words, Ui.Type.BODY, if (danger) R.color.danger else R.color.muted).apply {
            setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(12))
        })
    }

    /**
     * One choice: an icon (or a [lead] of its own make), its name and a line under it, its value or a tick at the end. One stop for TalkBack, read
     * as its name, line and value. A disabled row says why in its line; a [dim] one can be pressed all the same. [end]
     * is a view of its own at the row's end, whose words are in the line already or [said]. With no [onClick] it is only
     * said: there is nothing to choose.
     */
    fun row(
        label: CharSequence,
        note: CharSequence? = null,
        icon: Int? = null,
        value: CharSequence? = null,
        checked: Boolean = false,
        enabled: Boolean = true,
        lead: View? = null,
        end: View? = null,
        said: CharSequence? = null,
        dim: Boolean = false,
        onClick: (() -> Unit)?,
    ): View {
        val ink = when {
            !enabled || dim -> R.color.subtle
            checked -> R.color.accent
            else -> R.color.content
        }
        val texts = ui.column(ui.text(label, if (checked) Ui.Type.ITEM.weighted(600) else Ui.Type.ITEM, ink).apply {
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.END
        }).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        note?.let {
            texts.addView(ui.text(it, Ui.Type.META, R.color.muted).apply {
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
            })
        }
        val row = ui.row().apply {
            minimumHeight = ui.dp(56)
            setPadding(ui.dp(20), ui.dp(8), ui.dp(16), ui.dp(8))
            // The picked one is raised out of the sheet (the web's "a picked thing is raised").
            background = if (checked) ui.press(ui.raisedFace(), 14f, insetX = 8, insetY = 2) else if (onClick != null) ui.ripple() else null
            isEnabled = enabled
            isFocusable = true
            onClick?.let { press -> setOnClickListener { press() } }
            isClickable = enabled && onClick != null
            contentDescription = listOfNotNull(label, note, value, said).joinToString(", ")
        }
        icon?.let { row.addView(glyph(it, if (checked) R.color.accent else R.color.muted).apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = ui.dp(14) }) }
        lead?.let(row::addView)
        row.addView(texts)
        value?.let {
            row.addView(ui.text(it, Ui.Type.META, R.color.muted).apply {
                maxLines = 1
                setPadding(ui.dp(8), 0, 0, 0)
            })
        }
        end?.let(row::addView)
        if (checked) row.addView(glyph(R.drawable.ic_check, R.color.accent).apply { (layoutParams as LinearLayout.LayoutParams).marginStart = ui.dp(8) })
        row.descendants().forEach { it.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        // TalkBack says "selected" for the ticked one.
        row.isSelected = checked
        list.addView(row)
        return row
    }

    /** A setting that is on or off: its press turns it over in place, handing [turned] the answer ([Sheet.toggle]). */
    fun toggle(label: CharSequence, on: Boolean, turned: (Boolean) -> Unit) {
        val mark = SwitchMark(ui, on)
        val row = row(label, end = mark) {
            mark.on = !mark.on
            turned(mark.on)
        }
        ViewCompat.setAccessibilityDelegate(row, object : AccessibilityDelegateCompat() {
            // isChecked's replacement, setChecked(int), is API 36.
            @Suppress("DEPRECATION")
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Switch::class.java.name
                info.isCheckable = true
                info.isChecked = mark.on
            }
        })
    }

    /** A setting with more than two answers: the one it has at its end, and a press that opens them ([Sheet.value]). */
    fun value(label: CharSequence, value: CharSequence, onClick: () -> Unit) {
        val says = ui.text(value, Ui.Type.META, R.color.muted).apply {
            compoundDrawablePadding = ui.dp(4)
            setCompoundDrawablesRelative(null, null, ui.icon(R.drawable.ic_chevron_right, R.color.subtle).apply { setBounds(0, 0, ui.dp(16), ui.dp(16)) }, null)
        }
        row(label, end = says, said = value, onClick = onClick)
    }

    /** A hairline between two kinds of row. */
    fun divider() = list.addView(View(activity).apply {
        setBackgroundColor(ui.color(R.color.line_subtle))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(1)).apply { setMargins(0, ui.dp(8), 0, ui.dp(4)) }
    })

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
