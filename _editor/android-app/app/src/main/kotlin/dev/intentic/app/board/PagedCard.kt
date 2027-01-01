package dev.intentic.app.board

import android.annotation.SuppressLint
import android.content.res.ColorStateList
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.core.CardGroup
import dev.intentic.app.core.CardTitle
import dev.intentic.app.shell.SectionGlyph
import dev.intentic.app.ui.Tag
import dev.intentic.app.ui.Tone
import dev.intentic.app.ui.Ui

/** What the page's cards' presses reach (BoardView). */
interface PagedActs {
    /** Opens [card]'s own page, or [row]'s. */
    fun openPaged(card: PageCard, row: PageRow? = null)

    /** Does what the page does for [press] on [card], or on [row] of it. */
    fun pressPaged(card: PageCard, press: PagePress, row: PageRow? = null)

    /** Draws more of what [row]'s card lists; its page has what the app was not told. */
    fun morePaged(row: BoardRow.Paged)

    /** Back to the few it keeps at rest. */
    fun fewerPaged(card: PageCard)

    /** Opens or shuts a pile's foot. */
    fun pile(pile: String)

    /** Folds or opens what stands under a lane. */
    fun fold(group: CardGroup)
}

/**
 * A card of the web's board that is no agent's, drawn from what the page says of it ([PageCard]): its mark, its title and what
 * is at its end; what it says; what it lists, a line each, and how many more; why a press was refused; and its presses. A press
 * on it opens its page.
 */
@SuppressLint("ViewConstructor")
class PagedCard(private val ui: Ui, private val acts: PagedActs) : LinearLayout(ui.context) {
    private val pad = ui.dp(Ui.CARD_PADDING)
    private val mark = PagedMark(ui, side = 16).apply {
        // The ring's place on an agent's card, so the words of both start on one line down the board.
        layoutParams = LayoutParams(ui.dp(22), ui.dp(22)).apply { marginEnd = ui.dp(10) }
    }
    private val title = ui.text("", Ui.Type.CARD_TITLE).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val end = ui.end()
    private val says = ui.under(lines = 2)
    private val note = ui.under(lines = 2)
    private val failure = ui.refused()
    private val head = ui.column(
        ui.row(mark, title, end).apply { gravity = Gravity.TOP },
        says,
        note,
    ).apply { background = ui.cardPress() }
    private val list = ui.column()
    private val more = ui.button("", Ui.Tier.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = pad + ui.dp(INDENT - 8) }
    }
    private val presses = PagedPresses(ui).apply { setPadding(pad, 0, pad, 0) }

    init {
        orientation = VERTICAL
        background = ui.cardFace()
        addView(head)
        addView(list)
        addView(more)
        addView(failure, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { setMargins(pad + ui.dp(INDENT), 0, pad, 0) })
        addView(presses)
        for (piece in listOf(title, end, says, note)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun bind(row: BoardRow.Paged) {
        val card = row.card
        val opens = card.path != null
        val waits = card.busy || null in row.waiting
        mark.show(card.mark)
        title.text = card.title
        ui.sayEnd(end, card)
        says.put(card.says)
        note.put(card.note)
        failure.put(card.failure)
        bindLines(row)
        more.visibility = if (row.more > 0 || row.opened) VISIBLE else GONE
        more.text = when {
            row.more == 0 -> context.getString(R.string.ui_action_show_fewer)
            // One that keeps none at rest (what can wait) has nothing for these to be more than; how many is at its end.
            row.lines.isEmpty() -> context.getString(R.string.agents_agents_view_show_them)
            else -> context.getString(R.string.agents_child_rows_calls_more, row.more.toString())
        }
        more.contentDescription = "${more.text}, ${card.title}"
        more.setOnClickListener { if (row.more > 0) acts.morePaged(row) else acts.fewerPaged(card) }
        presses.bind(card.presses, card.title, waits) { acts.pressPaged(card, it) }
        // What follows a head stands close under it; a list's or a press's target has its own air.
        val follows = row.lines.isNotEmpty() || more.visibility == VISIBLE || presses.visibility == VISIBLE || failure.visibility == VISIBLE
        head.setPadding(pad, pad, pad, if (follows) ui.dp(if (row.lines.isEmpty()) 0 else 4) else pad)
        head.background = ui.cardPress(bottom = !follows)
        setPadding(0, 0, 0, if (follows) ui.dp(5) else 0)
        head.isClickable = opens
        head.isFocusable = opens
        head.setOnClickListener(if (opens) OnClickListener { acts.openPaged(card) } else null)
        head.isClickable = opens
        head.contentDescription = listOfNotNull(card.title, card.end, card.says, card.note, card.failure).joinToString(", ")
        ViewCompat.setScreenReaderFocusable(head, true)
    }

    private fun bindLines(row: BoardRow.Paged) {
        list.visibility = if (row.lines.isEmpty()) GONE else VISIBLE
        while (list.childCount > row.lines.size) list.removeViewAt(list.childCount - 1)
        while (list.childCount < row.lines.size) list.addView(PagedLine(ui))
        row.lines.forEachIndexed { index, line ->
            (list.getChildAt(index) as PagedLine).bind(line, waits = line.busy || line.id in row.waiting, open = { acts.openPaged(row.card, line) }) { acts.pressPaged(row.card, it, line) }
        }
    }
}

/**
 * One of the things a card lists. One with presses of its own is read as a card is, what it says under its title; one with
 * none is a line, what it says after the title and when at its end.
 */
@SuppressLint("ViewConstructor")
internal class PagedLine(private val ui: Ui, private val pad: Int = ui.dp(Ui.CARD_PADDING)) : LinearLayout(ui.context) {
    private val mark = PagedMark(ui, side = 14).apply { layoutParams = LayoutParams(ui.dp(22), ui.dp(18)).apply { marginEnd = ui.dp(10) } }
    private val title = ui.text("", Ui.Type.META).apply { ellipsize = TextUtils.TruncateAt.END }
    private val after = ui.text("", Ui.Type.META, R.color.subtle).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val end = ui.end()
    private val says = ui.under(lines = 1)
    private val note = ui.under(lines = 2)
    private val failure = ui.refused()
    private val head = ui.column(
        ui.row(mark, title, after, end).apply { gravity = Gravity.TOP },
        says,
        note,
    ).apply { setPadding(pad, 0, pad, 0) }
    private val presses = PagedPresses(ui).apply { setPadding(pad, 0, pad, 0) }

    init {
        orientation = VERTICAL
        addView(head)
        addView(failure, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { setMargins(pad + ui.dp(INDENT), 0, pad, 0) })
        addView(presses)
        for (piece in listOf(title, after, end, says, note)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun bind(line: PageRow, waits: Boolean, open: () -> Unit, press: (PagePress) -> Unit) {
        val pressed = line.presses.isNotEmpty()
        val opens = line.path != null
        mark.show(line.mark ?: PageMark())
        title.text = line.short?.let { ui.titled(CardTitle(it.subject, it.detail)) } ?: line.title
        ui.style(title, if (line.short == null) Ui.Type.META else Ui.Type.META.weighted(600))
        // One named in short is read down a list: always two lines, the second what it says.
        val under = pressed || line.short != null
        title.maxLines = if (pressed && line.short == null) 2 else 1
        // Beside what follows it, a line's title keeps the larger share of the row.
        title.layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        after.put(line.says.takeUnless { under })
        after.maxWidth = ui.dp(AFTER_WIDTH)
        says.put(line.says.takeIf { under })
        end.put(line.end)
        note.put(line.note)
        failure.put(line.failure)
        val tall = pressed || opens
        head.setPadding(pad, ui.dp(if (tall) 8 else 4), pad, ui.dp(if (presses(line)) 0 else if (tall) 8 else 4))
        head.minimumHeight = if (opens && !pressed) ui.dp(48) else 0
        head.background = if (opens) ui.ripple() else null
        head.setOnClickListener(if (opens) OnClickListener { open() } else null)
        head.isClickable = opens
        head.isFocusable = opens
        head.contentDescription = listOfNotNull(line.title, line.says, line.end, line.note, line.failure).joinToString(", ")
        ViewCompat.setScreenReaderFocusable(head, true)
        presses.bind(line.presses, line.title, waits, press)
    }

    private fun presses(line: PageRow) = line.presses.isNotEmpty()

    private companion object {
        /** The most a line gives to what follows its title. */
        const val AFTER_WIDTH = 116
    }
}

/** A card's or a line's presses, the one it is for last and plated, as every card's answers stand; none answers while one is on its way. */
@SuppressLint("ViewConstructor")
internal class PagedPresses(private val ui: Ui) : LinearLayout(ui.context) {
    init {
        orientation = HORIZONTAL
        gravity = Gravity.END or Gravity.CENTER_VERTICAL
        // The plates' drops fall a little outside them.
        clipChildren = false
        clipToPadding = false
    }

    private var shown = emptyList<PagePress>()

    fun bind(presses: List<PagePress>, of: String, waits: Boolean, press: (PagePress) -> Unit) {
        visibility = if (presses.isEmpty()) GONE else VISIBLE
        if (presses != shown) {
            shown = presses
            removeAllViews()
            for (one in presses) {
                addView(
                    ui.button(one.label, if (one.main) Ui.Tier.ACCENT else Ui.Tier.QUIET) {}.apply {
                        if (one.danger) setTextColor(ui.color(R.color.danger))
                        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = if (childCount == 0) 0 else ui.dp(8) }
                    },
                )
            }
        }
        presses.forEachIndexed { index, one ->
            getChildAt(index).apply {
                contentDescription = "${one.label}, $of"
                isEnabled = !waits
                alpha = if (waits) WAITING else 1f
                setOnClickListener { press(one) }
            }
        }
    }

    private companion object {
        const val WAITING = 0.5f
    }
}

/** The drawing at a card's head: the page's icon in its tone, a turning ring for what is under way, or a dot, hollow for what has yet to start. */
@SuppressLint("ViewConstructor")
internal class PagedMark(private val ui: Ui, side: Int) : FrameLayout(ui.context) {
    private val glyph = ImageView(context).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
    private val turning = ProgressBar(context).apply {
        isIndeterminate = true
        indeterminateTintList = ColorStateList.valueOf(ui.color(R.color.accent))
    }
    private val dot = View(context)
    private var shown: PageMark? = null

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        for (view in listOf(glyph, turning)) addView(view, LayoutParams(ui.dp(side), ui.dp(side), Gravity.CENTER))
        addView(dot, LayoutParams(ui.dp(DOT), ui.dp(DOT), Gravity.CENTER))
    }

    fun show(mark: PageMark) {
        if (mark == shown) return
        shown = mark
        val ink = when (mark.tone) {
            "primary" -> R.color.accent
            "success" -> R.color.success
            "warning" -> R.color.warning
            "danger" -> R.color.danger
            else -> null
        }
        turning.visibility = if (mark.spin) VISIBLE else GONE
        glyph.visibility = if (mark.glyph != null && !mark.spin) VISIBLE else GONE
        glyph.setImageDrawable(mark.glyph?.let { SectionGlyph(it, ui.color(ink ?: R.color.muted)) })
        dot.visibility = if (mark.glyph == null && !mark.spin) VISIBLE else GONE
        dot.background = round(ink)
    }

    private fun round(ink: Int?): Drawable = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        if (ink != null) setColor(ui.color(ink)) else setStroke(ui.dp(1), ui.color(R.color.subtle), ui.px(2f), ui.px(1.5f))
    }

    private companion object {
        const val DOT = 8
    }
}

// Words at a line's end: when it goes, how old it is, how many.
private fun Ui.end(): TextView = text("", Ui.Type.META, R.color.subtle).apply {
    maxLines = 1
    fontFeatureSettings = "tnum"
    compoundDrawablePadding = dp(5)
    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) }
}

// A card's own, said as the lit tag of a card that waits on the reader where its page says it does. The view was another
// card's a moment ago, so it is put back first.
private fun Ui.sayEnd(end: TextView, card: PageCard) {
    end.put(card.end)
    style(end, Ui.Type.META)
    end.setTextColor(color(R.color.subtle))
    end.setCompoundDrawablesRelative(null, null, null, null)
    val tone = when (card.loud) {
        "warning" -> Tone.WARNING
        "danger" -> Tone.DANGER
        else -> null
    }
    if (tone != null && card.end != null) say(end, card.end, Tag(tone, loud = true))
}

// Words under a title, on its edge.
private fun Ui.under(lines: Int): TextView = text("", Ui.Type.META, R.color.muted).apply {
    maxLines = lines
    ellipsize = TextUtils.TruncateAt.END
    setPadding(dp(INDENT), dp(2), 0, 0)
}

internal fun Ui.refused(): TextView = text("", Ui.Type.META, R.color.danger).apply { setPadding(0, dp(4), 0, dp(4)) }

internal fun TextView.put(words: String?) {
    text = words
    visibility = if (words.isNullOrBlank()) View.GONE else View.VISIBLE
}

/** From a card's padding to its words, past its mark. */
internal const val INDENT = 32

/** The heading of what stands in a group of its own ("Up next", "Routines", "Drafts"), which folds it: its name and how many it holds. */
@SuppressLint("ViewConstructor")
class GroupHeading(private val ui: Ui) : LinearLayout(ui.context) {
    private val label = ui.text("", Ui.Type.LABEL).apply { ui.onGround(this) }
    private val count = ui.text("", Ui.Type.META).apply {
        ui.onGround(this)
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(6) }
    }
    private val chevron = ImageView(context).apply {
        setImageDrawable(ui.icon(R.drawable.ic_expand, R.color.muted))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private var open = true

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = ui.dp(48)
        setPadding(ui.dp(16), ui.dp(6), ui.dp(16), 0)
        background = ui.press(null, 12f, insetX = 8, insetY = 8)
        isClickable = true
        isFocusable = true
        addView(label)
        addView(count)
        addView(chevron)
        for (piece in listOf(label, count)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        ViewCompat.setAccessibilityHeading(this, true)
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.addAction(if (open) AccessibilityNodeInfo.AccessibilityAction.ACTION_COLLAPSE else AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND)
            }
        }
    }

    fun bind(name: Int, holds: Int, folded: Boolean, fold: () -> Unit) {
        open = !folded
        label.setText(name)
        count.text = holds.toString()
        chevron.rotation = if (open) 180f else 0f
        contentDescription = "${label.text}, $holds"
        setOnClickListener { fold() }
    }
}
