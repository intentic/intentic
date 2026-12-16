package dev.intentic.app.board

import android.annotation.SuppressLint
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.core.NightHours
import dev.intentic.app.core.SandboxLogo
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars

/**
 * The board's top bar (redesign area 3, the mock's `.appbar`): the open sandbox's logo, its name and a chevron, which
 * open the sandbox sheet; then search, the night's moon and the account's avatar. The moon (redesign area 3b, the
 * web's `BoardNight.vue`) is bare at rest and lit while it is night, filled in the accent with the morning beside it;
 * it shows to whoever may change the hours, once the core has read them. Search turns the bar into the board's filter
 * (`BoardSearch.vue`): titles, ids and what was said in the chats, with Aa for match case, the match count, and a close;
 * with Everyone / Mine under it while the sandbox is shared (`BoardOwnerScope.vue`).
 */
@SuppressLint("ViewConstructor")
class BoardHeader(
    private val ui: Ui,
    sandboxes: () -> Unit,
    account: () -> Unit,
    night: (NightHours) -> Unit,
    private val changed: (query: String, matchCase: Boolean, mine: Boolean) -> Unit,
) : LinearLayout(ui.context) {
    private var matchCase = false
    private var mine = false
    private var shared = false
    private var sandboxName = ""
    private var sandboxLogo: SandboxLogo? = null

    /** The filter is out, in the bar's place. */
    var searching = false
        private set

    private val logo = sandboxLogo(ui, "").apply {
        (layoutParams as LayoutParams).marginEnd = ui.dp(9)
    }
    private val name = ui.text("", Ui.Type.HEADER).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }
    private val chevron = ImageView(context).apply {
        setImageDrawable(ui.icon(R.drawable.glyph_chevron_down, R.color.muted))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(6) }
    }
    private val sandbox = ui.row(logo, name, chevron).apply {
        minimumHeight = ui.dp(48)
        background = ui.press(null, 12f, insetY = 4)
        setPadding(ui.dp(4), 0, ui.dp(8), 0)
        isClickable = true
        isFocusable = true
        setOnClickListener { sandboxes() }
    }
    private val searchButton = ui.iconButton(R.drawable.glyph_search, context.getString(R.string.ui_search_bar_search)) { openSearch() }.apply {
        setImageDrawable(sized(R.drawable.glyph_search, 20, R.color.muted))
    }
    private val avatar = ui.iconButton(R.drawable.glyph_user, context.getString(R.string.shell_words_account)) { account() }.apply {
        setImageDrawable(avatarFace(ui))
    }

    // Redesign area 3b: the moon, its glyph and, while lit, the morning ("until 07:00").
    private var hours: NightHours? = null
    private var lit: Boolean? = null
    private val moonGlyph = ImageView(context).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(20), ui.dp(20))
    }
    private val moonUntil = ui.text("", Ui.Type.META, R.color.muted).apply {
        fontFeatureSettings = "tnum"
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(6) }
        visibility = GONE
    }
    private val moon = ui.row(moonGlyph, moonUntil).apply {
        gravity = Gravity.CENTER
        minimumWidth = ui.dp(48)
        minimumHeight = ui.dp(48)
        setPadding(ui.dp(14), 0, ui.dp(14), 0)
        background = ui.ripple()
        isClickable = true
        isFocusable = true
        visibility = GONE
        setOnClickListener { hours?.let(night) }
    }
    private val moonTurns = Runnable { drawNight() }
    private val bar = ui.row(sandbox, View(context).apply { layoutParams = LayoutParams(0, 0, 1f) }, searchButton, moon, avatar).apply {
        setPadding(ui.dp(8), 0, ui.dp(2), 0)
    }

    // The filter, in the bar's place while searching.
    private val input = EditText(context).apply {
        hint = context.getString(R.string.agents_words_filter_by_messages)
        contentDescription = context.getString(R.string.agents_agents_view_filter_agents_by_messages)
        inputType = InputType.TYPE_CLASS_TEXT
        imeOptions = EditorInfo.IME_ACTION_SEARCH
        isSingleLine = true
        background = null
        ui.style(this, Ui.Type.LEAD)
        setTextColor(ui.color(R.color.content))
        setHintTextColor(ui.color(R.color.subtle))
        setPadding(0, 0, 0, 0)
        minHeight = ui.dp(48)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val count = ui.text("", Ui.Type.META.weighted(500), R.color.subtle).apply {
        setPadding(ui.dp(4), 0, ui.dp(4), 0)
        visibility = GONE
    }
    private val case = ui.text(context.getString(R.string.ui_search_bar_aa), Ui.Type.LABEL, R.color.muted).apply {
        gravity = Gravity.CENTER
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
    private val field = ui.row(
        ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.glyph_search, R.color.subtle))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(10) }
        },
        input,
        count,
        case,
    ).apply {
        background = ui.surface(R.color.card, radius = 12, stroke = R.color.line)
        setPadding(ui.dp(12), 0, 0, 0)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val close = ui.iconButton(R.drawable.ic_board_close, context.getString(R.string.ui_action_close)) { closeSearch() }.apply {
        setImageDrawable(ui.icon(R.drawable.ic_board_close, R.color.muted))
    }
    private val filter = ui.row(field, close).apply {
        setPadding(ui.dp(12), 0, ui.dp(2), 0)
        visibility = GONE
    }

    // Everyone / Mine, one segmented control: the picked half raised out of its tray.
    private val everyone = segment(R.string.agents_agents_view_everyone) { choose(false) }
    private val only = segment(R.string.agents_agents_view_mine) { choose(true) }
    private val scope = LinearLayout(context).apply {
        gravity = Gravity.START
        setPadding(ui.dp(12), 0, ui.dp(12), ui.dp(4))
        addView(
            ui.row(everyone, only).apply {
                contentDescription = context.getString(R.string.agents_agents_view_whose_sessions)
                background = ui.surface(R.color.button_boring, radius = 999, stroke = R.color.line)
                setPadding(ui.dp(2), ui.dp(2), ui.dp(2), ui.dp(2))
            },
        )
        visibility = GONE
    }

    init {
        orientation = VERTICAL
        addView(
            FrameLayout(context).apply {
                minimumHeight = ui.dp(BAR_HEIGHT)
                addView(bar, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, ui.dp(BAR_HEIGHT)))
                addView(filter, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, ui.dp(BAR_HEIGHT)))
            },
        )
        addView(scope)
        padForBars(bottom = false)
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, before: Int, after: Int) = Unit

            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, after: Int) = Unit

            override fun afterTextChanged(text: Editable?) = say()
        })
        paint()
    }

    /** The open sandbox's name and logo; the sheet's own name when none is open. */
    fun sandbox(title: String, image: SandboxLogo?) {
        if (title == sandboxName && image == sandboxLogo) return
        sandboxName = title
        sandboxLogo = image
        name.text = title
        logo.show(title, image)
        sandbox.contentDescription = "$title, ${context.getString(R.string.sandbox_sandbox_switcher_sandboxes)}"
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        // The name as wide as itself, but never into the buttons' room, which a long name measured first would take; the
        // moon's room as wide as it says, its morning included.
        val moonRoom = if (moon.visibility == VISIBLE) {
            moon.measure(MeasureSpec.UNSPECIFIED, MeasureSpec.UNSPECIFIED)
            moon.measuredWidth
        } else {
            0
        }
        val most = MeasureSpec.getSize(widthMeasureSpec) - ui.dp(NAME_ROOM) - moonRoom
        if (most > 0 && name.maxWidth != most) name.maxWidth = most
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    /**
     * The open sandbox's night hours, null while unread or not the reader's to change: the moon redraws only when what
     * it says moves, and again by itself when the night begins or ends.
     */
    fun night(next: NightHours?) {
        if (next == hours) return
        hours = next
        drawNight()
    }

    // Lit or bare, and the morning while lit; then a wake at the next turn of the night (a timer sleeps with the phone,
    // so the window coming back into sight draws it again too).
    private fun drawNight() {
        removeCallbacks(moonTurns)
        val hours = hours
        val visibility = if (hours == null) GONE else VISIBLE
        if (moon.visibility != visibility) moon.visibility = visibility
        if (hours == null) {
            lit = null
            return
        }
        val now = System.currentTimeMillis()
        val night = BoardNight.of(hours, now)
        if (night.lit != lit) {
            lit = night.lit
            moonGlyph.setImageDrawable(if (night.lit) ui.icon(R.drawable.glyph_moon_fill, R.color.accent) else ui.icon(R.drawable.glyph_moon, R.color.muted))
            moonUntil.visibility = if (night.lit) VISIBLE else GONE
            moon.setPadding(ui.dp(if (night.lit) 10 else 14), 0, ui.dp(if (night.lit) 10 else 14), 0)
        }
        if (night.lit) {
            val until = nightUntil(context, night)
            if (moonUntil.text.toString() != until) moonUntil.text = until
        }
        moon.contentDescription = if (night.lit) {
            context.getString(R.string.agents_board_night_heading_night, android.text.format.DateFormat.getTimeFormat(context).format(java.util.Date(night.until)))
        } else {
            context.getString(R.string.agents_board_night_begin)
        }
        BoardNight.nextChange(hours, now)?.let { at -> postDelayed(moonTurns, (at - now).coerceAtLeast(0) + TURN_SLACK) }
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility == VISIBLE && hours != null) drawNight()
    }

    /** Search is offered while there is a board to filter. */
    fun searchable(on: Boolean) {
        val visibility = if (on) VISIBLE else GONE
        if (searchButton.visibility != visibility) searchButton.visibility = visibility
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
        this.shared = shared
        showScope()
        if (!shared && mine) choose(false)
    }

    /** How many cards the filter kept, while it filters. */
    fun matches(found: Int?) {
        count.visibility = if (found == null) GONE else VISIBLE
        count.text = found?.toString().orEmpty()
        count.contentDescription = found?.let { context.resources.getQuantityString(R.plurals.workspace_workspace_search_results_match_count, it, it) }
    }

    /** Search out: the filter takes the bar's place, its field focused and the keyboard up. */
    fun openSearch() {
        if (searching) return
        searching = true
        bar.visibility = INVISIBLE
        filter.visibility = VISIBLE
        showScope()
        input.requestFocus()
        // Once the field is laid out and focused in its window, which a keyboard asked for at once would not find.
        input.post { context.getSystemService(InputMethodManager::class.java)?.showSoftInput(input, 0) }
        say()
    }

    /** Search put away: the filter cleared, Everyone again, the bar back. */
    fun closeSearch() {
        if (!searching) return
        searching = false
        context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(input.windowToken, 0)
        input.clearFocus()
        query = ""
        matchCase = false
        mine = false
        paint()
        filter.visibility = GONE
        bar.visibility = VISIBLE
        showScope()
        say()
    }

    private fun showScope() {
        val visibility = if (searching && shared) VISIBLE else GONE
        if (scope.visibility != visibility) scope.visibility = visibility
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
        case.background = if (matchCase) ui.press(ui.surface(R.color.primary_tint, radius = 8), 8f, insetX = 8, insetY = 10) else ui.ripple()
        for ((view, on) in listOf(everyone to !mine, only to mine)) {
            view.setTextColor(ui.color(if (on) R.color.content else R.color.muted))
            view.background = ui.press(if (on) ui.raisedFace(radius = 14f) else null, 14f)
            view.isSelected = on
        }
    }

    private fun segment(label: Int, onClick: () -> Unit): TextView =
        ui.text(context.getString(label), Ui.Type.LABEL.weighted(500), R.color.muted).apply {
            gravity = Gravity.CENTER
            minHeight = ui.dp(32)
            minWidth = ui.dp(48)
            setPadding(ui.dp(14), 0, ui.dp(14), 0)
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

    private fun sized(drawable: Int, size: Int, tint: Int) =
        LayerDrawable(arrayOf(ui.icon(drawable, tint))).apply {
            setLayerSize(0, ui.dp(size), ui.dp(size))
            setLayerGravity(0, Gravity.CENTER)
        }

    private companion object {
        const val BAR_HEIGHT = 56
        // The buttons, the logo, the chevron and the bar's own insets beside the name.
        const val NAME_ROOM = 190
        // A turn of the night is drawn just after it, never a moment early.
        const val TURN_SLACK = 1_000L
    }
}

/** The account's avatar with no picture (the web's `AccountPanel.vue` trigger): the user glyph in a ringed circle, 30 dp. */
fun avatarFace(ui: Ui): LayerDrawable {
    val ring = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setStroke(ui.dp(1), ui.color(R.color.line_strong))
    }
    return LayerDrawable(arrayOf(ring, ui.icon(R.drawable.glyph_user, R.color.muted))).apply {
        setLayerSize(0, ui.dp(30), ui.dp(30))
        setLayerGravity(0, Gravity.CENTER)
        setLayerSize(1, ui.dp(16), ui.dp(16))
        setLayerGravity(1, Gravity.CENTER)
    }
}
