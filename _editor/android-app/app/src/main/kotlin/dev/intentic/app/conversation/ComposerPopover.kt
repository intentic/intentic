package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * The list over the composer's box while a `/` command or an `@` token is being typed (`ChatCommandPopover.vue`,
 * `ChatMentionPopover.vue`): a header naming what it lists, up to a few rows a thumb can reach, and one line under them
 * for an empty or short query. Capped and scrolled, so it stays over the box rather than becoming a wall.
 */
@SuppressLint("ViewConstructor")
class ComposerPopover(private val ui: Ui) : LinearLayout(ui.context) {
    /** One row: a command and what it does, a setting and its value, a file and its folder. */
    data class Item(val label: String, val detail: String? = null, val icon: Int? = null, val mono: Boolean = false, val pick: () -> Unit)

    private val header = ui.text("", 13f, 600, R.color.muted).apply {
        setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(6))
        ViewCompat.setAccessibilityHeading(this, true)
    }
    private val rows = ui.column()
    private val footer = ui.text("", 13f, 400, R.color.subtle).apply {
        setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(10))
        visibility = View.GONE
    }
    private val scroller = object : ScrollView(ui.context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) =
            super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(ui.dp(MAX_HEIGHT), MeasureSpec.AT_MOST))
    }.apply { addView(rows) }

    init {
        orientation = VERTICAL
        visibility = View.GONE
        background = ui.surface(R.color.card, radius = 14, stroke = R.color.line_strong)
        addView(header)
        addView(scroller, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(footer)
    }

    val shown: Boolean get() = visibility == View.VISIBLE

    fun show(title: String, items: List<Item>, note: String? = null) {
        header.text = title
        rows.removeAllViews()
        items.forEach { rows.addView(row(it)) }
        footer.text = note
        footer.visibility = if (note == null) View.GONE else View.VISIBLE
        scroller.scrollTo(0, 0)
        visibility = View.VISIBLE
    }

    fun hide() {
        if (visibility != View.GONE) visibility = View.GONE
    }

    private fun row(item: Item): View {
        val label = ui.text(item.label, 15f, 500, R.color.content, if (item.mono) R.font.jetbrains_mono else R.font.public_sans).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
        }
        val texts = ui.row(label).apply {
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        item.detail?.let {
            label.layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(10) }
            texts.addView(ui.text(it, 13f, 400, R.color.muted).apply {
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
            })
        }
        return ui.row().apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(14), 0, ui.dp(14), 0)
            background = ui.ripple()
            isClickable = true
            isFocusable = true
            contentDescription = listOfNotNull(item.label, item.detail).joinToString(", ")
            item.icon?.let { icon ->
                addView(ImageView(context).apply {
                    setImageDrawable(ui.icon(icon, R.color.muted))
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                    layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(10) }
                })
            }
            addView(texts)
            (0 until texts.childCount).forEach { texts.getChildAt(it).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
            setOnClickListener { item.pick() }
            layoutParams = LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }
    }

    private companion object {
        /** About five rows: the box and the keyboard stay in sight beneath it. */
        const val MAX_HEIGHT = 240
    }
}
