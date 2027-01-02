package dev.intentic.device.ui

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.device.Graph
import dev.intentic.device.R

/**
 * What the phone's own screens are built from, in code with plain Views and no layout files: a bar with the screen's name,
 * labelled groups of rows, a few words and buttons, all in the face of the app that carries this library ([Look]).
 * [compact] is a watch's: smaller type, centred, for a screen a few centimetres across.
 */
class Ui(private val context: Context, private val compact: Boolean = false) {
    private val density = context.resources.displayMetrics.density
    private val look: Look get() = Graph.host.look

    fun dp(value: Int): Int = (value * density).toInt()

    fun column(): LinearLayout = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

    // --- words -------------------------------------------------------------------------------------------------------

    fun title(text: String): TextView =
        if (compact) small(text, 17f, bold = true, above = 4, below = 4) else words(text, Look.Type.TITLE).apply {
            setPadding(dp(4), dp(8), dp(4), dp(6))
            ViewCompat.setAccessibilityHeading(this, true)
        }

    fun heading(text: String): TextView =
        if (compact) small(text, 14f, bold = true, above = 14, below = 4) else words(text, Look.Type.LABEL, Look.Ink.MUTED).apply {
            setPadding(dp(4), dp(20), dp(4), dp(8))
            ViewCompat.setAccessibilityHeading(this, true)
        }

    fun body(text: String, muted: Boolean = false): TextView =
        if (compact) small(text, 13f, muted = muted, above = 2, below = 2) else words(text, Look.Type.BODY, if (muted) Look.Ink.MUTED else Look.Ink.CONTENT).apply {
            setPadding(dp(4), dp(3), dp(4), dp(3))
        }

    /** What is worth saying once under a group. */
    fun note(text: String): TextView = words(text, Look.Type.NOTE, Look.Ink.MUTED).apply { setPadding(dp(4), dp(8), dp(4), 0) }

    fun mono(text: String): TextView =
        if (compact) small(text, 12f, above = 3, below = 3).apply {
            typeface = Typeface.MONOSPACE
            gravity = Gravity.START
        } else words(text, Look.Type.CODE).apply { setPadding(dp(4), dp(4), dp(4), dp(4)) }

    fun words(text: CharSequence, type: Look.Type, ink: Look.Ink = Look.Ink.CONTENT): TextView =
        TextView(context).apply {
            this.text = text
            look.style(this, type)
            setTextColor(look.ink(context, ink))
        }

    private fun small(text: String, size: Float, bold: Boolean = false, muted: Boolean = false, above: Int, below: Int): TextView =
        TextView(context).apply {
            this.text = text
            setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            if (muted) alpha = 0.7f
            setPadding(0, dp(above), 0, dp(below))
            gravity = Gravity.CENTER_HORIZONTAL
        }

    // --- presses -----------------------------------------------------------------------------------------------------

    fun button(text: String, tier: Look.Tier = Look.Tier.BORING, onClick: () -> Unit): TextView =
        if (compact) {
            Button(context).apply {
                this.text = text
                isAllCaps = false
                setOnClickListener { onClick() }
            }
        } else {
            look.button(context, text, tier, onClick).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
        }

    /** Buttons side by side, the first the one asked for. */
    fun buttons(vararg presses: TextView): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            presses.forEachIndexed { index, press ->
                addView(press, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { if (index > 0) marginStart = dp(8) })
            }
        }

    /** A line of text on the left and a button on the right. */
    fun action(text: String, label: String, onClick: () -> Unit): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(body(text), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(button(label, onClick = onClick))
        }

    /** A field to type into, [hint] standing in it while it is empty. */
    fun field(hint: String): EditText = if (compact) EditText(context).apply { this.hint = hint } else look.field(context, hint)

    // --- groups of rows ----------------------------------------------------------------------------------------------

    /** Rows on one plate, a hairline between them, each row's press in the plate's shape. */
    fun group(rows: List<View>): LinearLayout =
        column().apply {
            background = look.plate(context)
            rows.forEachIndexed { index, row ->
                if (row.isClickable) row.background = look.press(context, top = index == 0, bottom = index == rows.lastIndex)
                if (index < rows.lastIndex) row.foreground = Hairline(look.line(context), density)
                addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            }
        }

    /**
     * One row: its words, [note] under them, [value] beside them (or under them, where the two would crowd each other), and
     * a chevron where a press leads on. Without [press] it only says something.
     */
    fun row(
        title: String,
        note: String? = null,
        value: String? = null,
        ink: Look.Ink = Look.Ink.CONTENT,
        valueInk: Look.Ink = Look.Ink.MUTED,
        goes: Boolean = true,
        press: (() -> Unit)? = null,
    ): View =
        line(title, note, ink).apply {
            value?.let {
                val beside = words(it, Look.Type.NOTE, valueInk)
                val titleColumn = getChildAt(0) as LinearLayout
                val titleView = titleColumn.getChildAt(0) as TextView
                if (crowds(title, titleView, beside)) {
                    titleColumn.addView(beside.apply { setPadding(0, dp(2), 0, 0) }, 1)
                } else {
                    beside.gravity = Gravity.END
                    addView(beside, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(12) })
                }
            }
            if (press == null) return@apply
            if (goes) addView(icon(R.drawable.device_chevron), LinearLayout.LayoutParams(dp(14), dp(14)).apply { marginStart = dp(8) })
            pressed(press)
        }

    // Larger text, or a longer language, leaves no room for both on one line: the title would break inside its words. A short
    // value (a time) stays beside a title of any length.
    private fun crowds(title: String, titleView: TextView, value: TextView): Boolean {
        val room = dp(context.resources.configuration.screenWidthDp - ROW_FRAME)
        val wide = value.paint.measureText(value.text.toString())
        return wide > room / 4 && titleView.paint.measureText(title) + wide > room
    }

    /** A row that is a switch: pressed anywhere, said to TalkBack as one. */
    fun toggle(title: String, on: Boolean, note: String? = null, change: (Boolean) -> Unit): View =
        line(title, note, Look.Ink.CONTENT).apply {
            addView(look.mark(context, on).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(12) })
            pressed { change(!on) }
            accessibilityDelegate = object : View.AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = Switch::class.java.name
                    info.isCheckable = true
                    @Suppress("DEPRECATION")
                    info.isChecked = on
                }
            }
        }

    /** Something that waits on the person: what it is, why, and its presses, on a plate of its own. */
    fun ask(title: String, note: String?, vararg presses: TextView): View =
        column().apply {
            background = look.plate(context)
            setPadding(dp(14), dp(14), dp(14), dp(6))
            addView(words(title, Look.Type.ROW))
            note?.let { addView(words(it, Look.Type.NOTE, Look.Ink.MUTED).apply { setPadding(0, dp(3), 0, 0) }) }
            addView(buttons(*presses).apply { setPadding(0, dp(6), 0, 0) })
        }

    private fun line(title: String, note: String?, ink: Look.Ink): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(50)
            setPadding(dp(14), dp(9), dp(14), dp(9))
            val said = column()
            said.addView(words(title, Look.Type.ROW, ink))
            note?.let { said.addView(words(it, Look.Type.NOTE, Look.Ink.MUTED).apply { setPadding(0, dp(2), 0, 0) }) }
            addView(said, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }

    private fun View.pressed(press: () -> Unit) {
        isClickable = true
        isFocusable = true
        setOnClickListener { press() }
    }

    private fun icon(drawable: Int, ink: Look.Ink = Look.Ink.MUTED): ImageView =
        ImageView(context).apply {
            setImageDrawable(requireNotNull(context.getDrawable(drawable)).mutate().apply { setTint(look.ink(context, ink)) })
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }

    // --- screens -----------------------------------------------------------------------------------------------------

    /**
     * [content] as [activity]'s whole screen: under a bar with [title], and Back where there is somewhere to go back to,
     * scrolling, clear of the system's bars and the keyboard.
     */
    fun screen(activity: ComponentActivity, title: String, content: LinearLayout): ScrollView {
        activity.title = title
        val bar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(56)
            setPadding(dp(4), 0, dp(16), 0)
        }
        if (activity.isTaskRoot) {
            bar.setPadding(dp(16), 0, dp(16), 0)
        } else {
            bar.addView(icon(R.drawable.device_back, Look.Ink.CONTENT).apply {
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
                contentDescription = activity.getString(R.string.device_back)
                scaleType = ImageView.ScaleType.CENTER
                background = look.press(context, top = true, bottom = true)
                pressed { activity.onBackPressedDispatcher.onBackPressed() }
            }, LinearLayout.LayoutParams(dp(48), dp(48)))
        }
        bar.addView(words(title, Look.Type.PAGE).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            ViewCompat.setAccessibilityHeading(this, true)
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(4) })
        content.clipChildren = false
        content.clipToPadding = false
        val scroll = FieldScroll(activity).apply {
            clipToPadding = false
            isVerticalScrollBarEnabled = false
            addView(content)
        }
        val root = column().apply {
            addView(bar)
            addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        activity.setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            // The list runs on under a gesture bar, never under the system's buttons.
            val buttons = insets.getInsets(WindowInsetsCompat.Type.tappableElement()).bottom
            val foot = maxOf(insets.getInsets(WindowInsetsCompat.Type.ime()).bottom, buttons)
            view.setPadding(bars.left, bars.top, bars.right, foot)
            scroll.setPadding(0, 0, 0, maxOf(0, bars.bottom - foot))
            insets
        }
        return scroll
    }

    /**
     * A watch screen: [content] in a scroll view that the crown turns, padded so nothing sits in the corners a round
     * screen cuts off.
     */
    fun watchScreen(activity: Activity, content: LinearLayout): ScrollView {
        val metrics = activity.resources.displayMetrics
        val round = activity.resources.configuration.isScreenRound
        val side = (metrics.widthPixels * if (round) 0.12f else 0.04f).toInt()
        content.setPadding(side, (metrics.heightPixels * if (round) 0.16f else 0.04f).toInt(), side, (metrics.heightPixels * 0.22f).toInt())
        return ScrollView(activity).apply {
            isVerticalScrollBarEnabled = true
            isFocusable = true
            isFocusableInTouchMode = true
            addView(content)
        }
    }

    /**
     * Part of a screen that is drawn again only when what it says changed ([key]), and gone when there is nothing to say:
     * a screen that hears of every call the agent makes must not be rebuilt under a finger, or under TalkBack, which is
     * put back on the row it stood on.
     */
    class Part(context: Context) {
        val view: LinearLayout = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            clipChildren = false
            clipToPadding = false
        }
        private var drawn: Any? = null

        fun show(key: Any?, fill: (LinearLayout) -> Unit) {
            if (key == drawn && (key == null || view.childCount > 0)) return
            drawn = key
            val stood = path(view)
            view.removeAllViews()
            view.visibility = if (key == null) View.GONE else View.VISIBLE
            if (key == null) return
            fill(view)
            stood?.let(::back)
        }

        private fun path(from: ViewGroup): List<Int>? {
            for (index in 0 until from.childCount) {
                val child = from.getChildAt(index)
                if (child.isAccessibilityFocused) return listOf(index)
                if (child is ViewGroup) path(child)?.let { return listOf(index) + it }
            }
            return null
        }

        private fun back(path: List<Int>) {
            var at: View = view
            for (index in path) at = (at as? ViewGroup)?.getChildAt(index) ?: return
            at.post { at.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, Bundle()) }
        }
    }

    private class Hairline(color: Int, private val height: Float) : Drawable() {
        private val paint = Paint().apply { this.color = color }

        override fun draw(canvas: Canvas) {
            canvas.drawRect(bounds.left.toFloat(), bounds.bottom - height, bounds.right.toFloat(), bounds.bottom.toFloat(), paint)
        }

        override fun setAlpha(alpha: Int) = Unit

        override fun setColorFilter(filter: ColorFilter?) = Unit

        @Deprecated("Deprecated in Java")
        override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
    }

    private companion object {
        /** What a row's words do not get of the screen's width: its margins, its padding, the gap before a value, the chevron. */
        const val ROW_FRAME = 2 * 12 + 2 * 14 + 12 + 22
    }
}
