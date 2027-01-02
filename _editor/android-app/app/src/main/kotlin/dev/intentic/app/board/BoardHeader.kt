package dev.intentic.app.board

import android.annotation.SuppressLint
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
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.edit
import dev.intentic.app.R
import dev.intentic.app.core.SandboxLogo
import dev.intentic.app.core.WhenAway
import dev.intentic.app.shell.AvatarFace
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars

/**
 * The board's top bar (redesign area 3, the mock's `.appbar`): the open sandbox's logo, its name and a chevron, which
 * open the sandbox sheet, with a line under the name while its link is not up ([link]); then search, the moon and the
 * account's avatar. The moon (redesign area 3b, the web's `BoardAway.vue`) is "I'm leaving": bare at rest, filled in the
 * accent with a word beside it once pressed, until the owner is back; it shows to whoever may change the setting, once
 * the core has read it. Search turns the bar into the board's filter (`BoardSearch.vue`): titles, ids and what was said
 * in the chats, with the match count, whether capitals count (`Aa`) and a close. Under the bar, while the sandbox is
 * shared, stands whose cards the board shows: Everyone, Mine, or one other person's (`BoardOwnerScope.vue`).
 */
@SuppressLint("ViewConstructor")
class BoardHeader(
    private val ui: Ui,
    sandboxes: () -> Unit,
    account: () -> Unit,
    moonPressed: (WhenAway) -> Unit,
    private val changed: (query: String, owner: String?, matchCase: Boolean) -> Unit,
) : LinearLayout(ui.context) {
    private val prefs = context.applicationContext.getSharedPreferences("board", android.content.Context.MODE_PRIVATE)

    /** Whose cards the board shows, by address; null for everybody's. */
    var owner: String? = null
        private set
    private var owners = emptyList<PageOwner>()

    /** Capitals count in what is searched for: one choice, kept on this phone. */
    var matchCase = prefs.getBoolean(MATCH_CASE, false)
        private set
    private var sandboxName = ""
    private var sandboxLogo: SandboxLogo? = null
    private var linkWord: LinkWord? = null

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
    private val link = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
        visibility = GONE
    }
    private val sandbox = ui.row(logo, ui.column(ui.row(name, chevron), link)).apply {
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
    private val face = AvatarFace(ui)
    private val avatar = ui.iconButton(R.drawable.glyph_user, context.getString(R.string.shell_words_account)) { account() }.apply {
        setImageDrawable(face)
    }

    // Redesign area 3b: the moon, its glyph and, while lit, its word ("leaving").
    private var away: WhenAway? = null
    private var lit: Boolean? = null
    private val moonGlyph = ImageView(context).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(20), ui.dp(20))
    }
    private val moonWord = ui.text(context.getString(R.string.agents_board_away_lit), Ui.Type.META, R.color.muted).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(6) }
        visibility = GONE
    }
    private val moon = ui.row(moonGlyph, moonWord).apply {
        gravity = Gravity.CENTER
        minimumWidth = ui.dp(48)
        minimumHeight = ui.dp(48)
        setPadding(ui.dp(14), 0, ui.dp(14), 0)
        background = ui.ripple()
        isClickable = true
        isFocusable = true
        visibility = GONE
        setOnClickListener { away?.let(moonPressed) }
    }
    private val bar = ui.row(sandbox, View(context).apply { layoutParams = LayoutParams(0, 0, 1f) }, searchButton, moon, avatar).apply {
        setPadding(ui.dp(8), 0, ui.dp(2), 0)
    }

    // The filter, in the bar's place while searching.
    private var searchHint = context.getString(R.string.agents_agents_view_filter_agents_by_messages)
    private val input = EditText(context).apply {
        hint = context.getString(R.string.agents_words_filter_by_messages)
        // What it looks through, as the box's hint: said as its name, a screen reader would read that and never the words typed.
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.hintText = searchHint
            }
        }
        inputType = InputType.TYPE_CLASS_TEXT
        imeOptions = EditorInfo.IME_ACTION_SEARCH or Ui.IN_PLACE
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
    private val capitals = ui.text(context.getString(R.string.ui_search_bar_aa), Ui.Type.LABEL.weighted(500), R.color.subtle).apply {
        gravity = Gravity.CENTER
        minWidth = ui.dp(40)
        minHeight = ui.dp(48)
        contentDescription = context.getString(R.string.ui_search_bar_match_case)
        isClickable = true
        isFocusable = true
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Switch::class.java.name
                info.toggle(host.isSelected)
            }
        }
        setOnClickListener { matchCase(!matchCase) }
    }
    private val field = ui.row(
        ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.glyph_search, R.color.subtle))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(10) }
        },
        input,
        count,
        capitals,
    ).apply {
        background = ui.surface(R.color.card, radius = 12, stroke = R.color.line)
        setPadding(ui.dp(12), 0, ui.dp(2), 0)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val close = ui.iconButton(R.drawable.ic_board_close, context.getString(R.string.ui_action_close)) { closeSearch() }.apply {
        setImageDrawable(ui.icon(R.drawable.ic_board_close, R.color.muted))
    }
    private val filter = ui.row(field, close).apply {
        setPadding(ui.dp(12), 0, ui.dp(2), 0)
        visibility = GONE
    }

    // Everyone, Mine and the others, one segmented control: the picked one raised out of its tray.
    private val segments = ui.row().apply {
        contentDescription = context.getString(R.string.agents_agents_view_whose_sessions)
        background = ui.surface(R.color.button_boring, radius = 999, stroke = R.color.line)
        setPadding(ui.dp(2), ui.dp(2), ui.dp(2), ui.dp(2))
    }
    private val scope = HorizontalScrollView(context).apply {
        isHorizontalScrollBarEnabled = false
        clipToPadding = false
        setPadding(ui.dp(12), 0, ui.dp(12), ui.dp(4))
        addView(segments)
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
        // The board filters as it is typed: the keyboard's own search key puts the keyboard away from over what was found.
        input.setOnEditorActionListener { _, action, _ ->
            (action == EditorInfo.IME_ACTION_SEARCH).also { if (it) keyboard(false) }
        }
        paint()
    }

    /** The open sandbox's name and logo; the sheet's own name when none is open. */
    fun sandbox(title: String, image: SandboxLogo?) {
        if (title == sandboxName && image == sandboxLogo) return
        sandboxName = title
        sandboxLogo = image
        name.text = title
        logo.show(title, image)
        describe()
    }

    /** How the link stands while it is not up, under the sandbox's name; null once it is, or while a banner says why not. */
    fun link(word: LinkWord?) {
        if (word == linkWord) return
        linkWord = word
        if (word != null) {
            link.text = word.say(context, sandboxName)
            link.setTextColor(ui.color(if (word.trouble) R.color.warning else R.color.muted))
        }
        link.visibility = if (word == null) GONE else VISIBLE
        describe()
    }

    private fun describe() {
        sandbox.contentDescription = listOfNotNull(sandboxName, linkWord?.say(context, sandboxName), context.getString(R.string.sandbox_sandbox_switcher_sandboxes)).joinToString(", ")
    }

    /** The account's picture on the avatar (base64, as the core says it), or its glyph for none. */
    fun picture(data: String?) = face.picture(data)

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
     * What the open sandbox's agents do while the owner is away, null while unread or not the reader's to change: the moon
     * redraws only when what it says moves.
     */
    fun away(next: WhenAway?) {
        if (next == away) return
        away = next
        val visibility = if (next == null) GONE else VISIBLE
        if (moon.visibility != visibility) moon.visibility = visibility
        val left = next?.let { it.leftAt != null }
        if (left == lit) return
        lit = left
        if (left == null) return
        moonGlyph.setImageDrawable(if (left) ui.icon(R.drawable.glyph_moon_fill, R.color.accent) else ui.icon(R.drawable.glyph_moon, R.color.muted))
        moonWord.visibility = if (left) VISIBLE else GONE
        moon.setPadding(ui.dp(if (left) 10 else 14), 0, ui.dp(if (left) 10 else 14), 0)
        moon.contentDescription = context.getString(if (left) R.string.agents_board_away_left else R.string.agents_board_away_leave)
    }

    /** The sandbox's own words for its threads or agents. */
    fun words(words: Vocabulary) {
        input.hint = context.getString(words.searchAgents)
        searchHint = context.getString(words.searchAgentsHint)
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

    /** Whose cards may be picked, the reader's own first among [people]; none while nobody else can hold work here, and the board is everybody's. */
    fun shared(people: List<PageOwner>) {
        if (people != owners) {
            owners = people
            segments.removeAllViews()
            if (people.isNotEmpty()) {
                segments.addView(segment(context.getString(R.string.agents_agents_view_everyone), null))
                for (one in people) segments.addView(segment(one.label, one.email))
            }
            scope.visibility = if (people.isEmpty()) GONE else VISIBLE
            paint()
        }
        if (people.isEmpty() && owner != null) choose(null)
    }

    /** The board of another sandbox, and whose cards of it were last picked. */
    fun picked(owner: String?) {
        this.owner = owner
        paint()
    }

    /** Whether capitals count, from the field's own press or the empty board's way out of it. */
    fun matchCase(on: Boolean) {
        if (on == matchCase) return
        matchCase = on
        prefs.edit { putBoolean(MATCH_CASE, on) }
        paint()
        say()
    }

    /** How many cards the filter kept, while it filters and there is a number to say. */
    fun matches(found: Int?) {
        count.visibility = if (found == null) GONE else VISIBLE
        count.text = found?.let { context.resources.getQuantityString(R.plurals.workspace_workspace_search_results_match_count, it, it) }.orEmpty()
    }

    /** Search out: the filter takes the bar's place, its field focused and the keyboard up. */
    fun openSearch() {
        if (searching) return
        searching = true
        bar.visibility = INVISIBLE
        filter.visibility = VISIBLE
        input.requestFocus()
        // Once the field is laid out and focused in its window, which a keyboard asked for at once would not find.
        input.post { keyboard(true) }
        say()
    }

    /** Search put away: the filter cleared, the bar back. */
    fun closeSearch() {
        if (!searching) return
        searching = false
        keyboard(false)
        input.clearFocus()
        query = ""
        filter.visibility = GONE
        bar.visibility = VISIBLE
        say()
    }

    private fun keyboard(up: Boolean) {
        val keys = context.getSystemService(InputMethodManager::class.java) ?: return
        if (up) keys.showSoftInput(input, 0) else keys.hideSoftInputFromWindow(input.windowToken, 0)
    }

    private fun choose(next: String?) {
        if (next == owner) return
        owner = next
        paint()
        say()
    }

    private fun say() = changed(query, owner, matchCase)

    private fun paint() {
        for (index in 0 until segments.childCount) {
            val view = segments.getChildAt(index) as TextView
            val on = (view.tag as String?).equals(owner, ignoreCase = true)
            view.setTextColor(ui.color(if (on) R.color.content else R.color.muted))
            view.background = ui.press(if (on) ui.raisedFace(radius = 14f) else null, 14f)
            view.isSelected = on
        }
        capitals.setTextColor(ui.color(if (matchCase) R.color.accent else R.color.subtle))
        capitals.background = ui.press(if (matchCase) ui.surface(R.color.primary_tint, radius = 8) else null, 8f, insetX = 4, insetY = 10)
        capitals.isSelected = matchCase
    }

    private fun segment(label: String, whose: String?): TextView =
        ui.text(label, Ui.Type.LABEL.weighted(500), R.color.muted).apply {
            tag = whose
            gravity = Gravity.CENTER
            maxLines = 1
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
            setOnClickListener { choose(whose) }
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
        const val MATCH_CASE = "matchCase"
    }
}
