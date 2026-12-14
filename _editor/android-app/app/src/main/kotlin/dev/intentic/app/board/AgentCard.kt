package dev.intentic.app.board

import android.content.res.ColorStateList
import android.graphics.drawable.InsetDrawable
import android.text.TextUtils
import android.view.Gravity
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
import dev.intentic.app.ui.Ui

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
}

/**
 * One agent's card, as the web's phone card draws it (`AgentCard.vue`, compact fit): its ring and title; a row of its
 * live clock (or its age) and its corner (the standing word, or the resting glyph); the line saying how its last turn
 * failed; the step it is on; Land now on work ready to land; its reactions; and the agents it started, in its tray.
 * The head is one TalkBack stop that opens the chat, and its long press is the card's menu; the land press, each
 * reaction and each tray row are stops of their own.
 */
class AgentCard(private val ui: Ui, private val acts: CardActs, private val ages: AgeText) : LinearLayout(ui.context) {
    private val ring = RingView(context).apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(1) }
    }
    private val title = ui.text("", 15f, 600, R.color.content).apply {
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(10) }
    }
    private val clock = ui.text("", 13f, 500, R.color.muted).apply {
        compoundDrawablePadding = ui.dp(4)
        maxLines = 1
    }
    private val mark = ImageView(context).apply {
        layoutParams = LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(8) }
    }
    private val chip = ui.text("", 12f, 600, R.color.warning).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        compoundDrawablePadding = ui.dp(4)
        setPadding(ui.dp(8), ui.dp(2), ui.dp(8), ui.dp(2))
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val glyph = ui.dot(R.color.faint, size = 10).apply {
        (layoutParams as LayoutParams).marginStart = ui.dp(8)
    }
    private val failure = line(R.drawable.ic_board_alert)
    private val step = line(R.drawable.ic_board_arrow)
    private val head = LinearLayout(context).apply {
        orientation = VERTICAL
        setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
        background = ui.ripple()
        isClickable = true
        isLongClickable = true
        isFocusable = true
        addView(ui.row(ring, title).apply { gravity = Gravity.TOP })
        addView(
            ui.row(clock, mark, View(context).apply { layoutParams = LayoutParams(0, 0, 1f) }, chip, glyph).apply {
                setPadding(0, ui.dp(8), 0, 0)
            },
        )
        addView(failure)
        addView(step)
    }
    // Land now, its tick beside its word in the middle of a green press (CardLandPresses' look).
    private val landing = ui.row(
        android.widget.ImageView(context).apply {
            setImageDrawable(ui.icon(R.drawable.ic_check, R.color.success))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(6) }
        },
        ui.text(context.getString(R.string.agents_words_land_now), 14f, 600, R.color.success).apply {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        },
    ).apply {
        gravity = Gravity.CENTER
        minimumHeight = ui.dp(48)
        background = android.graphics.drawable.RippleDrawable(
            ColorStateList.valueOf(ui.color(R.color.primary_tint)),
            InsetDrawable(ui.surface(R.color.success_tint, radius = 10, stroke = R.color.success), 0, ui.dp(4), 0, ui.dp(4)),
            null,
        )
        isClickable = true
        isFocusable = true
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
            setMargins(ui.dp(14), 0, ui.dp(14), ui.dp(6))
        }
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Button::class.java.name
            }
        }
    }
    private val reactions = LinearLayout(context).apply {
        orientation = HORIZONTAL
        setPadding(ui.dp(10), 0, ui.dp(10), ui.dp(4))
    }
    private val tray = LinearLayout(context).apply {
        orientation = VERTICAL
        // Under the title's edge, not the ring's (ChildRows' inset): the rows read as the card's own.
        setPadding(ui.dp(30), 0, ui.dp(6), ui.dp(6))
    }
    private var card: BoardCard? = null
    // The tray's riders whose corner is a clock, moved on with the card's own.
    private val riderClocks = ArrayList<Pair<BoardCard, TextView>>()

    init {
        orientation = VERTICAL
        background = ui.surface(R.color.card, radius = 14, stroke = R.color.line_subtle)
        clipToOutline = true
        addView(head)
        addView(landing)
        addView(reactions)
        addView(tray)
        for (piece in listOf(title, clock, chip, failure, step)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        mark.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun line(icon: Int): TextView =
        ui.text("", 13f, 400, R.color.muted).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            compoundDrawablePadding = ui.dp(6)
            setCompoundDrawablesRelativeWithIntrinsicBounds(small(icon, R.color.muted), null, null, null)
            setPadding(0, ui.dp(6), 0, 0)
        }

    private fun small(icon: Int, tint: Int, side: Int = 14) = ui.icon(icon, tint).apply { setBounds(0, 0, ui.dp(side), ui.dp(side)) }

    fun bind(card: BoardCard, tray: Tray?, evidence: String?, now: Long) {
        this.card = card
        title.text = titleOf(card)
        ring.show(card.ring, quiet = card.archived, children = tray?.total ?: 0)
        val chipped = CardWords.chip(context, card)
        chip.visibility = if (chipped == null) GONE else VISIBLE
        glyph.visibility = if (chipped == null && !card.working) VISIBLE else GONE
        if (chipped != null) {
            chip.text = chipped.text
            chip.setTextColor(ui.color(chipped.ink))
            chip.background = ui.surface(chipped.wash, radius = 999)
            chip.setCompoundDrawablesRelative(if (chipped.family) small(R.drawable.ic_board_subagents, chipped.ink, 12) else null, null, null, null)
        } else {
            (glyph.background as android.graphics.drawable.GradientDrawable).setColor(ui.color(CardWords.statusInk(card.status)))
        }
        mark.visibility = if (card.autoApprove == null) GONE else VISIBLE
        mark.setImageDrawable(ui.icon(R.drawable.ic_board_bolt, if (card.autoApprove == AutoApproveMark.Own) R.color.accent else R.color.subtle))
        val failed = CardWords.failure(context, card)
        failure.visibility = if (failed == null) GONE else VISIBLE
        if (failed != null) {
            failure.text = failed.text
            failure.setCompoundDrawablesRelative(small(R.drawable.ic_board_alert, if (failed.danger) R.color.danger else R.color.warning), null, null, null)
        }
        // The step it is on, while there is one and no failure speaks: the checklist line or the tool and its target.
        // Under a filter, what it found said in the chat instead, in quotes.
        step.text = evidence?.let { "“$it”" } ?: card.activity.orEmpty()
        step.setCompoundDrawablesRelative(small(if (evidence != null) R.drawable.ic_board_search else R.drawable.ic_board_arrow, R.color.muted), null, null, null)
        step.visibility = if (evidence == null && (card.activity.isNullOrBlank() || failed != null)) GONE else VISIBLE
        landing.visibility = if (offersLand(card)) VISIBLE else GONE
        landing.contentDescription = "${context.getString(R.string.agents_words_land_now)}, ${title.text}"
        bindReactions(card)
        bindTray(card, tray)
        tick(now)
        head.setOnClickListener { acts.open(card) }
        head.setOnLongClickListener {
            acts.menu(card)
            true
        }
        landing.setOnClickListener { acts.land(card) }
        // TalkBack's actions menu reaches the long press by name, as the web's menu button does.
        ViewCompat.replaceAccessibilityAction(head, AccessibilityActionCompat.ACTION_LONG_CLICK, context.getString(R.string.shared_menu)) { _, _ ->
            acts.menu(card)
            true
        }
    }

    /** Moves the clock on to [now] without rebinding the rest. */
    fun tick(now: Long) {
        val card = card ?: return
        val started = card.startedAt
        if (card.working && started != null) {
            clock.text = ages.elapsed((now - started.toLong()) / 1000)
            clock.setTextColor(ui.color(R.color.accent))
            clock.setCompoundDrawablesRelative(small(CardWords.activityIcon(card.tool), R.color.accent, 12), null, null, null)
        } else {
            clock.text = ages.of(ageOf(card.archivedAt ?: card.answeredAt, now))
            clock.setTextColor(ui.color(R.color.muted))
            clock.setCompoundDrawablesRelative(null, null, null, null)
        }
        head.contentDescription = describe(card)
        for ((child, corner) in riderClocks) {
            corner.text = clockOf(child, now)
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
            clock.text,
            approve,
            failure.text.takeIf { failure.visibility == VISIBLE },
            step.text.takeIf { step.visibility == VISIBLE },
            checklist,
        ).joinToString(", ")
    }

    private fun offersLand(card: BoardCard) = acts.canShip && !card.archived && card.status == "ready"

    private fun bindReactions(card: BoardCard) {
        reactions.removeAllViews()
        reactions.visibility = if (card.reactions.isEmpty()) GONE else VISIBLE
        for (reaction in card.reactions) {
            reactions.addView(
                ui.text("${reaction.emoji} ${reaction.count}", 13f, 500, if (reaction.mine) R.color.link else R.color.muted).apply {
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
        val name = ui.text(titleOf(child), 14f, 500, R.color.content).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(8) }
        }
        val chipped = CardWords.chip(context, child)
        val corner = ui.text(
            chipped?.text ?: clockOf(child, System.currentTimeMillis()),
            12f,
            600,
            chipped?.ink ?: if (child.working) R.color.accent else R.color.muted,
        ).apply {
            maxLines = 1
            setPadding(ui.dp(8), ui.dp(2), ui.dp(8), ui.dp(2))
            chipped?.let { background = ui.surface(it.wash, radius = 999) }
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
        val text = ui.text(label, 13f, 500, R.color.muted).apply {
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
}

/** A press that is on or off, as TalkBack says a toggle ("checked", "not checked"). */
@Suppress("DEPRECATION") // setChecked(Int), its replacement, is API 36 only; the boolean form is what older phones read.
fun AccessibilityNodeInfo.toggle(on: Boolean) {
    isCheckable = true
    isChecked = on
}
