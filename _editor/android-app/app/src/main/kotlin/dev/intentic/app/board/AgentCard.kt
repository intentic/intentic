package dev.intentic.app.board

import android.content.res.ColorStateList
import android.graphics.Rect
import android.graphics.drawable.InsetDrawable
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.TouchDelegate
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import dev.intentic.app.R
import dev.intentic.app.core.AutoApproveMark
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.ui.Ui
import kotlin.math.ceil

/** What a card's presses reach: the board answers each (BoardView). */
interface CardActs {
    fun open(card: BoardCard)

    fun menu(card: BoardCard)

    fun land(card: BoardCard)

    fun react(card: BoardCard, emoji: String, on: Boolean)

    /** Opens or shuts a host's tray, or the finished riders folded inside it. */
    fun tray(host: String, finished: Boolean)

    /** The reader may land work here (the web's `canShip`: maintainer and up). */
    val canShip: Boolean

    // Redesign area 5 (board answers): a waiting card's own presses.
    /** Answers [card]'s ask [request] from the card: held for the Undo window, then sent; [said] is the receipt's word. */
    fun answer(card: BoardCard, request: String, answer: CardAnswer, @androidx.annotation.StringRes said: Int)

    /** Opens the answer sheet on [card]'s ask; for a question answered in the reader's [ownWords], on its field. */
    fun sheet(card: BoardCard, ownWords: Boolean = false)

    /** Carries [card]'s last turn on from where it stopped short (`BoardCard.continues`). */
    fun carryOn(card: BoardCard)
}

/**
 * One agent's card: its ring, its title and how long ago it answered; under them, only where there is something to say,
 * one line of its standing's word and what stands behind it (the step a running turn is on with its clock, how the last
 * turn failed, what there is to land); what the filter found said in it; what it waits on the reader for, with its
 * fastest answer ([CardAsk]); Land now, or Continue on a turn that stopped short; its reactions; and the agents it
 * started, in its tray. A word the card says again below it is left off ([CardWords.chipShown]). The head is one TalkBack
 * stop that opens the chat, and its long press is the card's menu; the answer's presses, Land now, Continue, each
 * reaction and each tray row are stops of their own.
 */
class AgentCard(private val ui: Ui, private val acts: CardActs, private val ages: AgeText) : LinearLayout(ui.context) {
    private val ring = RingView(context).apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(1) }
    }
    private val title = ui.text("", Ui.Type.CARD_TITLE).apply {
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, ui.dp(1), 0, 0)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(10) }
    }
    private val mark = side(topMargin = 3)
    // Landed work's tick: the one resting state worth a mark, as it is done and out of the reader's hands.
    private val landed = side(topMargin = 3).apply { setImageDrawable(ui.icon(R.drawable.ic_check, R.color.success)) }
    private val age = ui.text("", Ui.Type.META, R.color.subtle).apply {
        maxLines = 1
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val chip = ui.chip().apply { compoundDrawablePadding = ui.dp(4) }
    private val note = ui.text("", Ui.Type.META, R.color.muted).apply {
        ellipsize = TextUtils.TruncateAt.END
        compoundDrawablePadding = ui.dp(6)
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val clock = ui.text("", Ui.Type.META.weighted(500), R.color.accent).apply {
        maxLines = 1
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val standing = ui.row(chip, note, clock).apply { setPadding(0, ui.dp(Ui.CARD_GAP), 0, 0) }
    private val evidence = ui.text("", Ui.Type.META, R.color.muted).apply {
        // A quote is cut to about 160 characters round what was found (`quoteOf`): three lines hold it.
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, ui.dp(Ui.CARD_GAP), 0, 0)
    }
    private val foundFace by lazy(LazyThreadSafetyMode.NONE) { ui.face(R.font.public_sans, ui.weight(600)) }
    private val pad = ui.dp(Ui.CARD_PADDING)
    private val head = LinearLayout(context).apply {
        orientation = VERTICAL
        setPadding(pad, pad, pad, pad)
        background = ui.cardPress()
        isClickable = true
        isLongClickable = true
        isFocusable = true
        // The age sits on the title's own line: the row's baselines, which its text views have and its marks do not.
        addView(ui.row(ring, title, mark, landed, age).apply { gravity = Gravity.TOP })
        addView(standing)
        addView(evidence)
    }
    // Land now: the land pill, its tick before its word (CardLandPresses' accent tier in the success tone).
    private val landing = ui.land(context.getString(R.string.agents_words_land_now)) { card?.let(acts::land) }.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            setMargins(pad, 0, pad, 0)
        }
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Button::class.java.name
            }
        }
    }
    private val carryOn = ui.button(context.getString(R.string.ui_action_continue), Ui.Tier.ACCENT) { card?.let(acts::carryOn) }.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { setMargins(pad, 0, pad, 0) }
    }
    private val reactions = LinearLayout(context).apply {
        orientation = HORIZONTAL
        setPadding(pad - ui.dp(4), 0, pad, 0)
    }
    private val tray = LinearLayout(context).apply {
        orientation = VERTICAL
        // Under the title's edge, not the ring's (ChildRows' inset): the rows read as the card's own.
        setPadding(ui.dp(30), 0, ui.dp(6), ui.dp(6))
    }
    // A waiting card's answer, made the first time this view shows one (redesign area 5).
    private var ask: CardAsk? = null
    private var card: BoardCard? = null
    private val reached = Rect()
    // The tray's riders whose corner is a clock, moved on with the card's own.
    private val riderClocks = ArrayList<Pair<BoardCard, TextView>>()

    init {
        orientation = VERTICAL
        // The card's face casts its drop outside the card: the list leaves its children unclipped (BoardView).
        background = ui.cardFace()
        addView(head)
        addView(landing)
        addView(carryOn)
        addView(reactions)
        addView(tray)
        for (piece in listOf(title, age, chip, note, clock, evidence)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    // A title of one line with something under it is 36dp of press. What stands under it leaves the card's ground bare
    // beside it (a pill's own row) or over it (a question's words), and the 48 a finger is promised are taken from that;
    // a press standing there keeps its own.
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        val finger = ui.dp(48)
        if (head.height >= finger || height <= head.height) {
            touchDelegate = null
        } else if (reached.right != width || touchDelegate == null) {
            reached.set(0, 0, width, finger)
            touchDelegate = TouchDelegate(reached, head)
        }
    }

    private fun side(topMargin: Int) = ImageView(context).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(14), ui.dp(14)).apply { setMargins(ui.dp(8), ui.dp(topMargin), 0, 0) }
    }

    private fun small(icon: Int, tint: Int, side: Int = 14) = ui.icon(icon, tint).apply { setBounds(0, 0, ui.dp(side), ui.dp(side)) }

    fun bind(row: BoardRow.Card, now: Long) {
        val card = row.card
        this.card = card
        bindAsk(card, row.ask)
        title.text = titleOf(card)
        ring.show(card.ring, quiet = card.archived, children = row.tray?.total ?: 0)
        mark.visibility = if (card.autoApprove == null) GONE else VISIBLE
        mark.setImageDrawable(ui.icon(R.drawable.ic_board_bolt, if (card.autoApprove == AutoApproveMark.Own) R.color.accent else R.color.subtle))
        landed.visibility = if (card.status == "landed") VISIBLE else GONE
        bindStanding(card, row)
        evidence.visibility = if (row.evidence == null) GONE else VISIBLE
        row.evidence?.let { evidence.text = quoted(it) }
        landing.visibility = if (offersLand(card)) VISIBLE else GONE
        landing.contentDescription = "${context.getString(R.string.agents_words_land_now)}, ${title.text}"
        carryOn.visibility = if (card.continues == true && !card.archived && !row.settled) VISIBLE else GONE
        carryOn.contentDescription = "${carryOn.text}, ${title.text}"
        bindReactions(card)
        bindTray(card, row.tray)
        // The head keeps the card's padding below it only when nothing follows; what follows stands in a 48dp target
        // whose own inset is the gap, and the card ends 13dp under the last plate.
        val asks = ask?.visibility == VISIBLE
        val lands = landing.visibility == VISIBLE
        val carries = carryOn.visibility == VISIBLE
        val hangs = reactions.visibility == VISIBLE || tray.visibility == VISIBLE
        val follows = asks || lands || carries || hangs
        head.setPadding(pad, pad, pad, if (follows) 0 else pad)
        // A 32dp plate last (an answer's, Continue) stands 8dp inside its target: 5 more, and the card ends 13 under it.
        val plateLast = (asks || carries) && !lands && !hangs
        setPadding(0, 0, 0, if (plateLast) ui.dp(5) else if (follows) ui.dp(3) else 0)
        head.background = ui.cardPress(bottom = !follows)
        tick(now)
        head.setOnClickListener { acts.open(card) }
        head.setOnLongClickListener {
            acts.menu(card)
            true
        }
        // TalkBack's actions menu reaches the long press by name, as the web's menu button does.
        ViewCompat.replaceAccessibilityAction(head, AccessibilityActionCompat.ACTION_LONG_CLICK, context.getString(R.string.shared_menu)) { _, _ ->
            acts.menu(card)
            true
        }
    }

    // The answer under the head: made once, the first time this view shows a waiting card.
    private fun bindAsk(card: BoardCard, form: AskForm?) {
        if (form == null) {
            ask?.visibility = GONE
            return
        }
        val view = ask ?: CardAsk(ui, acts).also {
            ask = it
            addView(it, 1, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        }
        view.visibility = VISIBLE
        view.bind(card, form)
    }

    // The line under the title, and none at all where the title and its age say everything.
    private fun bindStanding(card: BoardCard, row: BoardRow.Card) {
        val chipped = CardWords.chip(context, card)?.takeIf { CardWords.chipShown(card, row.ask, row.settled) }
        chip.visibility = if (chipped == null) GONE else VISIBLE
        if (chipped != null) {
            chip.text = chipped.text
            ui.tone(chip, chipped.ink, chipped.wash)
            chip.setCompoundDrawablesRelative(if (chipped.family) small(R.drawable.ic_board_subagents, chipped.ink, 12) else null, null, null, null)
        }
        val failed = if (row.settled) null else CardWords.failure(context, card)
        // What the reader found it by speaks instead of the step it is on, and so does what it asks of them.
        val step = card.activity?.takeIf { it.isNotBlank() && row.evidence == null && row.ask == null }
            ?: if (card.working && row.evidence == null) context.getString(R.string.ui_status_working) else null
        val said: CharSequence? = failed?.text ?: step ?: if (offersLand(card)) written(card) else null
        val clocked = card.working && card.startedAt != null
        // Empty, it still holds the clock at the row's end.
        note.visibility = if (said != null) VISIBLE else if (clocked) INVISIBLE else GONE
        note.text = said
        note.maxLines = if (failed != null) 2 else 1
        note.setCompoundDrawablesRelative(
            when {
                failed != null -> small(R.drawable.ic_board_alert, if (failed.danger) R.color.danger else R.color.warning)
                step != null -> small(CardWords.activityIcon(card.tool), if (card.working) R.color.accent else R.color.muted)
                else -> null
            },
            null, null, null,
        )
        (note.layoutParams as LayoutParams).marginStart = if (chipped == null) 0 else ui.dp(8)
        clock.visibility = if (clocked) VISIBLE else GONE
        age.visibility = if (clocked) GONE else VISIBLE
        standing.visibility = if (chipped == null && said == null && !clocked) GONE else VISIBLE
    }

    // "+64 −12 · 7 files", as the shade says it (Shade.readyBody): how much Land now would put in the reader's files.
    private fun written(card: BoardCard): CharSequence? {
        val files = card.diffFiles?.toInt()?.takeIf { it > 0 } ?: return null
        val text = SpannableStringBuilder()
        fun lines(count: UInt?, sign: Char, ink: Int) {
            if (count == null) return
            if (text.isNotEmpty()) text.append(' ')
            val start = text.length
            text.append(sign).append(count.toString())
            text.setSpan(ForegroundColorSpan(ui.color(ink)), start, text.length, SPAN)
        }
        lines(card.diffInsertions, '+', R.color.success)
        lines(card.diffDeletions, '−', R.color.danger)
        if (text.isNotEmpty()) text.append(" · ")
        return text.append(context.resources.getQuantityString(R.plurals.chat_chat_land_strip_files, files, files))
    }

    // What was said, in quotes, the words it was found by in the content's ink and heavier.
    private fun quoted(found: Evidence): CharSequence {
        val text = SpannableStringBuilder("“").append(found.text).append('”')
        for (mark in found.marks) {
            text.setSpan(ForegroundColorSpan(ui.color(R.color.content)), mark.first + 1, mark.last + 2, SPAN)
            text.setSpan(Ui.FaceSpan(foundFace), mark.first + 1, mark.last + 2, SPAN)
        }
        return text
    }

    /** Moves the clocks on to [now] without rebinding the rest. */
    fun tick(now: Long) {
        val card = card ?: return
        (if (clock.visibility == VISIBLE) clock else age).moveTo(clockOf(card, now))
        head.contentDescription = describe(card)
        for ((child, corner) in riderClocks) {
            corner.moveTo(clockOf(child, now))
            (corner.parent as? View)?.contentDescription = "${titleOf(child)}, ${CardWords.status(context, child.status)}, ${corner.text}"
        }
    }

    private fun clockOf(card: BoardCard, now: Long): String {
        val started = card.startedAt
        return if (card.working && started != null) ages.elapsed((now - started.toLong()) / 1000) else ages.of(ageOf(card.archivedAt ?: card.answeredAt, now))
    }

    private fun describe(card: BoardCard): String {
        val chipped = CardWords.chip(context, card)?.text ?: if (card.working) context.getString(R.string.ui_status_working) else CardWords.status(context, card.status)
        val total = card.ring.segments.toInt()
        val checklist = if ((card.checklistTotal ?: 0u) > 0u) "${card.ring.filled}/$total" else null
        val approve = when (card.autoApprove) {
            null -> null
            else -> context.getString(R.string.agents_auto_approve_mark)
        }
        return listOfNotNull(
            title.text,
            chipped,
            if (clock.visibility == VISIBLE) clock.text else age.text,
            approve,
            note.text.takeIf { note.visibility == VISIBLE && it != chipped },
            evidence.text.takeIf { evidence.visibility == VISIBLE },
            ask?.takeIf { it.visibility == VISIBLE }?.spoken,
            checklist,
        ).joinToString(", ")
    }

    private fun offersLand(card: BoardCard) = acts.canShip && !card.archived && card.status == "ready"

    private fun bindReactions(card: BoardCard) {
        reactions.removeAllViews()
        reactions.visibility = if (card.reactions.isEmpty()) GONE else VISIBLE
        for (reaction in card.reactions) {
            reactions.addView(
                ui.text("${reaction.emoji} ${reaction.count}", Ui.Type.META.weighted(500), if (reaction.mine) R.color.link else R.color.muted).apply {
                    gravity = Gravity.CENTER
                    minHeight = ui.dp(48)
                    minWidth = ui.dp(48)
                    setPadding(ui.dp(10), 0, ui.dp(10), 0)
                    val pill = ui.surface(if (reaction.mine) R.color.primary_tint else R.color.overlay, radius = 999, stroke = R.color.line_subtle)
                    background = android.graphics.drawable.RippleDrawable(
                        ColorStateList.valueOf(ui.color(R.color.primary_tint)),
                        InsetDrawable(pill, ui.dp(4), ui.dp(10), ui.dp(4), ui.dp(10)),
                        null,
                    )
                    isClickable = true
                    isFocusable = true
                    contentDescription = "${reaction.emoji} ${reaction.count}"
                    accessibilityDelegate = object : AccessibilityDelegate() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            info.toggle(reaction.mine)
                        }
                    }
                    setOnClickListener { acts.react(card, reaction.emoji, !reaction.mine) }
                },
            )
        }
    }

    private fun bindTray(card: BoardCard, shown: Tray?) {
        tray.removeAllViews()
        riderClocks.clear()
        tray.visibility = if (shown == null) GONE else VISIBLE
        if (shown == null) return
        for (child in shown.asks) tray.addView(rider(child))
        val others = shown.rest.size + shown.finished.size
        if (others > 0) {
            val label = if (shown.working > 0) {
                context.getString(R.string.agents_child_rows_working_count, shown.working, shown.total)
            } else {
                context.getString(R.string.agents_child_rows_started_count, shown.total)
            }
            tray.addView(fold(label, shown.open) { acts.tray(card.id, finished = false) })
        }
        if (!shown.open) return
        for (child in shown.rest) tray.addView(rider(child))
        if (shown.finished.isNotEmpty()) {
            tray.addView(fold(context.getString(R.string.agents_child_rows_finished, shown.finished.size), shown.finishedOpen) { acts.tray(card.id, finished = true) })
            if (shown.finishedOpen) for (child in shown.finished) tray.addView(rider(child))
        }
    }

    // A row in the tray: the rider's small ring, its title and its corner; a press opens its chat, a long press its menu.
    private fun rider(child: BoardCard): View {
        val ring = RingView(context, sizeDp = 16f).apply { show(child.ring, quiet = child.archived, children = 0) }
        val name = ui.text(titleOf(child), Ui.Type.ITEM).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(8) }
        }
        val chipped = CardWords.chip(context, child)
        val corner = ui.chip().apply {
            text = chipped?.text ?: clockOf(child, System.currentTimeMillis())
            ui.tone(this, chipped?.ink ?: if (child.working) R.color.accent else R.color.muted, chipped?.wash ?: android.R.color.transparent)
            if (chipped == null) riderClocks += child to this
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
        }
        return ui.row(ring, name, corner).apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(8), 0, ui.dp(8), 0)
            background = ui.ripple()
            isClickable = true
            isLongClickable = true
            contentDescription = listOfNotNull(name.text, chipped?.text ?: CardWords.status(context, child.status), corner.text.takeIf { chipped == null }).joinToString(", ")
            for (piece in listOf(name, corner)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            setOnClickListener { acts.open(child) }
            setOnLongClickListener {
                acts.menu(child)
                true
            }
        }
    }

    private fun fold(label: String, open: Boolean, toggle: () -> Unit): View {
        val text = ui.text(label, Ui.Type.META.weighted(500), R.color.muted).apply {
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(8) }
        }
        val chevron = ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.ic_expand, R.color.muted))
            rotation = if (open) 180f else 0f
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        return ui.row(ui.row().apply { layoutParams = LayoutParams(ui.dp(16), ui.dp(16)) }, text, chevron).apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(8), 0, ui.dp(8), 0)
            background = ui.ripple()
            isClickable = true
            text.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            contentDescription = label
            accessibilityDelegate = object : AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = android.widget.Button::class.java.name
                    // Expanded or collapsed, as TalkBack says a disclosure.
                    info.addAction(if (open) AccessibilityNodeInfo.AccessibilityAction.ACTION_COLLAPSE else AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND)
                }
            }
            setOnClickListener { toggle() }
        }
    }

    private fun titleOf(card: BoardCard): String =
        card.title?.takeIf { it.isNotBlank() } ?: context.getString(R.string.agents_agent_status_untitled_agent)

    private companion object {
        const val SPAN = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
    }
}

/**
 * A clock's next words, in a box as wide as they are: "4m 6s" after "4m 5s" only draws this view again. One left to wrap
 * its words lays the screen out for each, and a board that is laid out draws the whole window, once a second for as long
 * as an agent works.
 */
internal fun TextView.moveTo(words: String) {
    if (text.contentEquals(words)) return
    // Never narrower than the ink itself, which Android 15 and up break a line by: "4m 6s" would lose its seconds.
    val ink = Rect().also { paint.getTextBounds(words, 0, words.length, it) }
    val room = maxOf(ceil(Layout.getDesiredWidth(words, paint)).toInt(), maxOf(0, ink.right) - minOf(0, ink.left))
    val wide = room + compoundPaddingLeft + compoundPaddingRight
    if (layoutParams.width != wide) layoutParams = layoutParams.apply { width = wide }
    text = words
}

/** A press that is on or off, as TalkBack says a toggle ("checked", "not checked"). */
@Suppress("DEPRECATION") // setChecked(Int), its replacement, is API 36 only; the boolean form is what older phones read.
fun AccessibilityNodeInfo.toggle(on: Boolean) {
    isCheckable = true
    isChecked = on
}
