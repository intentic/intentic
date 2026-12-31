package dev.intentic.app.conversation

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.Drawable
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.core.graphics.ColorUtils
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import dev.intentic.app.R
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.SheetFrame
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox

/**
 * A sheet up from the bottom, as the web's phone menus are: a grabber, an optional heading, then rows of an icon, a
 * label and a line of hint under it. A plain Dialog, as the sandbox switcher's, so no Material theme comes with it.
 *
 * One that is [searched] keeps its height whatever its rows come to, with what [pin] put over them in place: a list
 * that narrows as its search is typed would otherwise move the field under the finger.
 */
class Sheet(private val activity: Activity, heading: CharSequence?, private val searched: Boolean = false) {
    val ui = Ui(activity)
    private val dialog = Dialog(activity)
    private val top: LinearLayout = ui.column(ui.handle())
    val list: LinearLayout = ui.column().apply { setPadding(0, 0, 0, ui.dp(24)) }
    private var named: View? = null
    // Where the next row goes.
    private var into = list

    init {
        heading?.let(::heading)
    }

    /** The sheet's name over its rows, a heading to TalkBack, with [end] (a press on what it names) after it. */
    fun heading(text: CharSequence, end: View? = null) {
        val name = ui.text(text, Ui.Type.HEADER).apply {
            setPadding(ui.dp(20), ui.dp(12), if (end == null) ui.dp(20) else ui.dp(8), ui.dp(8))
            ViewCompat.setAccessibilityHeading(this, true)
        }
        val head = if (end == null) name else {
            name.layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            ui.row(name, end).apply { setPadding(0, 0, ui.dp(8), 0) }
        }
        named = head
        top.addView(head)
    }

    /** A view that stays over the rows as they scroll. */
    fun pin(view: View) = top.addView(view)

    /** A place among the rows, filled once its rows are known ([fill]). */
    fun part(): LinearLayout = ui.column().also(list::addView)

    /** Draws [rows] into [part], in place of what it held. */
    fun fill(part: LinearLayout, rows: Sheet.() -> Unit) {
        part.removeAllViews()
        into = part
        rows()
        into = list
    }

    /** A hairline between two groups of rows; nothing where no row is above it. */
    fun divider() {
        if (list.childCount == 0) return
        list.addView(View(activity).apply { setBackgroundColor(ui.color(R.color.line_subtle)) }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(1)).apply {
            topMargin = ui.dp(6)
            bottomMargin = ui.dp(6)
        })
    }

    /** A small label over a group of rows, as the web's "Notify me". */
    fun section(text: CharSequence) {
        list.addView(ui.text(text, Ui.Type.LABEL, R.color.subtle).apply {
            setPadding(ui.dp(20), ui.dp(12), ui.dp(20), ui.dp(4))
            ViewCompat.setAccessibilityHeading(this, true)
        })
    }

    /**
     * A row: one TalkBack stop that reads its label and hint. [checked] marks one of a group's answers (a tick in place
     * of its icon, said as checked); [enabled] false greys it and ignores presses, as the web's disabled rows. A row
     * without an icon keeps its place, to line up with its neighbours'; [inset] false drops it, for a list with none.
     * [end] is what stands at the row's end, and [drawn] a drawing of the page's own in place of an [icon].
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
        inset: Boolean = true,
        end: View? = null,
        drawn: Drawable? = null,
        onClick: (Row) -> Unit,
    ): Row {
        val mark = ImageView(activity).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = if (!inset) LinearLayout.LayoutParams(0, 0) else LinearLayout.LayoutParams(ui.dp(20), ui.dp(20)).apply {
                marginEnd = ui.dp(14)
                topMargin = ui.dp(1)
            }
        }
        val title = ui.text(label, Ui.Type.ITEM, ink)
        val under = (if (mono) ui.mono(hint ?: "") else ui.text(hint ?: "", Ui.Type.META, R.color.subtle)).apply {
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
        end?.let { view.addView(it, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            gravity = Gravity.CENTER_VERTICAL
            marginStart = ui.dp(12)
        }) }
        val row = Row(view, mark, title, under, icon, tint)
        row.checked = checked
        row.enabled = enabled
        if (drawn != null && checked != true) {
            mark.setImageDrawable(drawn)
            mark.visibility = View.VISIBLE
        }
        view.setOnClickListener { if (row.enabled) onClick(row) }
        into.addView(view)
        return row
    }

    /**
     * A setting that is on or off, with the switch that says which at its end: what it does is one sentence whichever it
     * is, and a press turns it over in place, handing [turned] the new answer. The sheet stays, so the answer is seen.
     */
    fun toggle(icon: Int, label: CharSequence, hint: CharSequence?, on: Boolean, turned: (on: Boolean, back: () -> Unit) -> Unit): Row {
        val mark = SwitchMark(ui, on)
        val row = row(icon, label, hint, end = mark) {
            mark.on = !mark.on
            // Refused: back as it was.
            turned(mark.on) { mark.on = !mark.on }
        }
        ViewCompat.setAccessibilityDelegate(row.view, object : AccessibilityDelegateCompat() {
            // isChecked's replacement, setChecked(int), is API 36.
            @Suppress("DEPRECATION")
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Switch::class.java.name
                info.isCheckable = true
                info.isChecked = mark.on
            }
        })
        return row
    }

    /** A setting with more than two answers: the one it has at its end, and a press that opens them. */
    fun value(icon: Int, label: CharSequence, value: CharSequence, onClick: (Row) -> Unit): Row {
        val says = ui.text(value, Ui.Type.META, R.color.muted).apply {
            compoundDrawablePadding = ui.dp(4)
            setCompoundDrawablesRelative(null, null, ui.icon(R.drawable.ic_chevron_right, R.color.subtle).apply { setBounds(0, 0, ui.dp(16), ui.dp(16)) }, null)
        }
        return row(icon, label, end = says, onClick = onClick)
    }

    /** A view of the caller's own, in the list. */
    fun add(view: View) = list.addView(view)

    fun show() {
        val rows = ScrollView(activity).apply { addView(list) }
        // Searched on a phone held sideways, its name gives its line to what is found.
        val whole = LowColumn(ui, writing = LowColumn.IN_A_FIELD) { named?.visibility = if (it) View.GONE else View.VISIBLE }.apply {
            addView(this@Sheet.top)
            addView(rows)
            background = ui.sheetFace()
        }
        rows.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, if (searched) 0 else LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        dialog.setContentView(SheetFrame(activity, TALLEST, fills = searched, shut = dialog::dismiss).apply {
            addView(whole, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, if (searched) FrameLayout.LayoutParams.MATCH_PARENT else FrameLayout.LayoutParams.WRAP_CONTENT))
        })
        dialog.window?.apply {
            ui.sheetWindow(this, whole)
            @Suppress("DEPRECATION")
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        dialog.showOverSandbox(activity)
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

    private companion object {
        /** How much of the screen a sheet may take. */
        const val TALLEST = 0.88f
    }
}

/** A switch as the platform draws one, in the theme's inks: the state of a [Sheet.toggle], which is the press. */
@SuppressLint("ViewConstructor")
class SwitchMark(private val ui: Ui, on: Boolean) : View(ui.context) {
    private val track = Paint(Paint.ANTI_ALIAS_FLAG)
    private val thumb = Paint(Paint.ANTI_ALIAS_FLAG)
    // 0 off, 1 on: where the thumb is on its way.
    private var at = if (on) 1f else 0f
    private var move: ValueAnimator? = null

    var on = on
        set(value) {
            if (field == value) return
            field = value
            move?.cancel()
            move = ValueAnimator.ofFloat(at, if (value) 1f else 0f).apply {
                duration = MOVE_MS
                addUpdateListener {
                    at = it.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension(ui.dp(WIDTH), ui.dp(HEIGHT))

    override fun onDraw(canvas: Canvas) {
        val radius = height / 2f
        track.color = ColorUtils.blendARGB(ui.color(R.color.line), ui.color(R.color.accent), at)
        canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, track)
        thumb.color = ColorUtils.blendARGB(ui.color(R.color.muted), ui.color(R.color.canvas), at)
        val along = if (layoutDirection == LAYOUT_DIRECTION_RTL) 1f - at else at
        canvas.drawCircle(radius + (width - height) * along, radius, radius - ui.dp(4), thumb)
    }

    private companion object {
        const val WIDTH = 40
        const val HEIGHT = 24
        const val MOVE_MS = 120L
    }
}
