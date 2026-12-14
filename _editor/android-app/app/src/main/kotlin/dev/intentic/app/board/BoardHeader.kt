package dev.intentic.app.board

import android.content.res.ColorStateList
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.ui.Ui

/**
 * The board's header: Everyone / Mine while the sandbox is shared (`BoardOwnerScope.vue`), and the filter
 * (`BoardSearch.vue`): titles, ids and what was said in the chats, with Aa for match case, the match count and a clear.
 */
class BoardHeader(private val ui: Ui, private val changed: (query: String, matchCase: Boolean, mine: Boolean) -> Unit) : LinearLayout(ui.context) {
    private var matchCase = false
    private var mine = false
    private val everyone = segment(R.string.agents_agents_view_everyone) { choose(false) }
    private val only = segment(R.string.agents_agents_view_mine) { choose(true) }
    private val scope = ui.row(everyone, only).apply {
        contentDescription = context.getString(R.string.agents_agents_view_whose_sessions)
        setPadding(ui.dp(12), 0, ui.dp(12), 0)
    }
    private val input = EditText(context).apply {
        hint = context.getString(R.string.agents_words_filter_by_messages)
        contentDescription = context.getString(R.string.agents_agents_view_filter_agents_by_messages)
        inputType = InputType.TYPE_CLASS_TEXT
        imeOptions = EditorInfo.IME_ACTION_SEARCH
        isSingleLine = true
        background = null
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        setTextColor(ui.color(R.color.content))
        setHintTextColor(ui.color(R.color.subtle))
        typeface = ui.face(R.font.public_sans, 400)
        setPadding(0, 0, 0, 0)
        minHeight = ui.dp(48)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val count = ui.text("", 12f, 500, R.color.subtle).apply {
        setPadding(ui.dp(4), 0, ui.dp(4), 0)
        visibility = GONE
    }
    private val case = ui.text(context.getString(R.string.ui_search_bar_aa), 13f, 600, R.color.muted).apply {
        gravity = android.view.Gravity.CENTER
        minWidth = ui.dp(48)
        minHeight = ui.dp(48)
        contentDescription = context.getString(R.string.ui_search_bar_match_case)
        isClickable = true
        isFocusable = true
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.toggle(matchCase)
            }
        }
        setOnClickListener { setMatchCase(!matchCase) }
    }
    private val clear = ui.iconButton(R.drawable.ic_board_close, context.getString(R.string.ui_action_clear_filter)) { query = "" }.apply {
        setImageDrawable(ui.icon(R.drawable.ic_board_close, R.color.muted))
        visibility = GONE
    }

    init {
        orientation = VERTICAL
        addView(scope)
        val glass = ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.ic_board_search, R.color.subtle))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(20), ui.dp(20)).apply { marginEnd = ui.dp(8) }
        }
        addView(
            ui.row(glass, input, count, case, clear).apply {
                background = ui.surface(R.color.card, radius = 12, stroke = R.color.line)
                setPadding(ui.dp(12), 0, 0, 0)
                layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { setMargins(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(4)) }
            },
        )
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, before: Int, after: Int) = Unit

            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, after: Int) = Unit

            override fun afterTextChanged(text: Editable?) {
                clear.visibility = if (text.isNullOrEmpty()) GONE else VISIBLE
                say()
            }
        })
        paint()
    }

    var query: String
        get() = input.text.toString()
        set(value) {
            if (value != query) input.setText(value)
            input.setSelection(input.text.length)
        }

    fun setMatchCase(on: Boolean) {
        if (on == matchCase) return
        matchCase = on
        paint()
        say()
    }

    /** Everyone / Mine is drawn only while somebody else can hold work here; off it, the board is the reader's. */
    fun shared(shared: Boolean) {
        scope.visibility = if (shared) VISIBLE else GONE
        if (!shared && mine) choose(false)
    }

    /** How many cards the filter kept, while it filters. */
    fun matches(found: Int?) {
        count.visibility = if (found == null) GONE else VISIBLE
        count.text = found?.toString().orEmpty()
        count.contentDescription = found?.let { context.resources.getQuantityString(R.plurals.workspace_workspace_search_results_match_count, it, it) }
    }

    private fun choose(on: Boolean) {
        if (on == mine) return
        mine = on
        paint()
        say()
    }

    private fun say() = changed(query, matchCase, mine)

    private fun paint() {
        case.setTextColor(ui.color(if (matchCase) R.color.link else R.color.muted))
        case.background = if (matchCase) InsetDrawable(ui.surface(R.color.primary_tint, radius = 8), ui.dp(8), ui.dp(10), ui.dp(8), ui.dp(10)) else ui.ripple()
        for ((view, on) in listOf(everyone to !mine, only to mine)) {
            view.setTextColor(ui.color(if (on) R.color.content else R.color.muted))
            val pill = ui.surface(if (on) R.color.card else R.color.canvas, radius = 999, stroke = if (on) R.color.line else null)
            view.background = RippleDrawable(ColorStateList.valueOf(ui.color(R.color.primary_tint)), InsetDrawable(pill, 0, ui.dp(10), 0, ui.dp(10)), null)
            view.isSelected = on
        }
    }

    private fun segment(label: Int, onClick: () -> Unit): TextView =
        ui.text(context.getString(label), 13f, 600, R.color.muted).apply {
            gravity = android.view.Gravity.CENTER
            minHeight = ui.dp(48)
            minWidth = ui.dp(48)
            setPadding(ui.dp(12), 0, ui.dp(12), 0)
            isClickable = true
            isFocusable = true
            accessibilityDelegate = object : AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = android.widget.RadioButton::class.java.name
                    info.toggle(host.isSelected)
                }
            }
            setOnClickListener { onClick() }
        }
}
