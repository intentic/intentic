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
import dev.intentic.app.core.Standing
import dev.intentic.app.state.Vocabulary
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

    /** Opens [card]'s changes, with the report of a land that was refused. */
    fun review(card: BoardCard)

    /** Carries [card]'s last turn on from where it stopped short (`BoardCard.continues`). */
    fun carryOn(card: BoardCard)

    /** Sends what is booked in [card] now, ahead of its time (`BoardCard.booked`). */
    fun sendBooked(card: BoardCard)

    /** Does what the page does for [press] on what it says of an agent, or on [row] of it. */
    fun pressFace(face: PageFace, press: PagePress, row: PageRow? = null)

    /** Opens the page [row] of an agent's card leads to. */
    fun openFace(face: PageFace, row: PageRow)
}

/**
 * One agent's card, a line tall where its title is: its ring, its title, its standing's word, and how long its turn has
 * run or how long ago it answered. Under them, only where there is something to say: whose it is and what it runs on, and the
 * lines and presses the web's card has beyond this one ([PageFace]); how the last turn failed; what the
 * filter found said in it; the reader's own words to it, kept and not sent; what it waits on the reader for, with its fastest answer ([CardAsk]); the press that lands its work beside what
 * there is to land, Send now beside when what is booked in it goes, or Continue on a turn that stopped short; its reactions; and the agents it started, in its tray. The
 * step a running turn is on is the web board's to show, which has the room. A word the card says again below it is left
 * off ([CardWords.chipShown]). The head is one TalkBack stop that opens the chat, and its long press is the card's menu;
 * the ring that counts the agents it started opens and shuts its tray, and it, the answer's presses, Land now, Continue,
 * Send now, each reaction and each tray row are stops of their own.
 */
class AgentCard(private val ui: Ui, private val acts: CardActs, private val ages: AgeText) : LinearLayout(ui.context), Clocked {
    // In a finger's 48dp with the ring where the card's padding puts it, so the count is a press of its own.
    private val ring = RingView(context, insetDp = Ui.CARD_PADDING.toFloat()).apply {
        layoutParams = LayoutParams(ui.dp(FINGER), ui.dp(FINGER))
        accessibilityDelegate = Discloses { opened }
    }
    // Worn only while the ring is a press: a view that is none shows the head's own press again in it.
    private val ringPress by lazy(LazyThreadSafetyMode.NONE) { ui.press(null, FINGER / 2f, insetX = 2, insetY = 2) }
    private val title = ui.text("", Ui.Type.CARD_TITLE).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val mark = side(topMargin = 2)
    // How finished work rests where that is worth a mark: a tick for what landed, done and out of the reader's hands, and
    // the branch for what a person told to stay in its own copy, which would else look like nothing was made.
    private val rests = side(topMargin = 2)
    // How long the turn has run, in the accent, while one does; else how long ago the last one answered.
    private val age = ui.text("", Ui.Type.META, R.color.subtle).apply {
        maxLines = 1
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val chip = ui.tag().apply {
        // A language's longest word for a standing leaves the title most of the line.
        maxWidth = ui.dp(132)
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    // What vouches for its work, as the page says it.
    private val vouched = ui.row().apply { layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT) }
    private var vouching = emptyList<PageFace.Mark>()
    // Whose it is, what it runs on and where.
    private val facts = ui.text("", Ui.Type.META, R.color.subtle).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, ui.dp(2), 0, 0)
    }
    // How the last turn failed.
    private val failed = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        compoundDrawablePadding = ui.dp(6)
        setPadding(0, ui.dp(NOTE_GAP), 0, 0)
    }
    private val evidence = ui.text("", Ui.Type.META, R.color.muted).apply {
        // A quote is cut to about 160 characters round what was found (`quoteOf`): three lines hold it.
        maxLines = 3
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, ui.dp(NOTE_GAP), 0, 0)
    }
    // The reader's own words to it, kept and not sent.
    private val unsent = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, ui.dp(NOTE_GAP), 0, 0)
    }
    private val foundFace by lazy(LazyThreadSafetyMode.NONE) { ui.face(R.font.public_sans, ui.weight(600)) }
    private val pad = ui.dp(Ui.CARD_PADDING)
    private val body = ui.column(
        // The age and the chip sit on the title's own line: the row's baselines, which its text views have and its marks do not.
        ui.row(title, vouched, chip, mark, rests, age).apply { gravity = Gravity.TOP },
        facts,
        failed,
        evidence,
        unsent,
    ).apply { layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = pad + ui.dp(22 + 10 - FINGER) } }
    private val head = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.TOP
        isBaselineAligned = false
        background = ui.cardPress()
        isClickable = true
        isLongClickable = true
        isFocusable = true
        addView(ring)
        addView(body)
    }
    // Land now: the land pill, its tick before its word (CardLandPresses' accent tier in the success tone).
    private val landing = ui.land("") { card?.let(acts::land) }.apply {
        accessibilityDelegate = object : AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = android.widget.Button::class.java.name
            }
        }
    }
    // What Land now would put in the reader's files, beside it.
    private val written = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(10) }
    }
    private val lands = ui.row(landing, written).apply {
        setPadding(pad, 0, pad, 0)
        // The land plate's drop falls a little outside it.
        clipChildren = false
        clipToPadding = false
    }
    private val carryOn = ui.button(context.getString(R.string.ui_action_continue), Ui.Tier.ACCENT) { card?.let(acts::carryOn) }.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { setMargins(pad, 0, pad, 0) }
    }
    // Nothing is asked of the reader where it goes by itself: words with no plate, as the web's (`CardSendNow.vue`).
    private val sendNow = ui.button(context.getString(R.string.chat_chat_queue_send_now), Ui.Tier.QUIET, glyph = R.drawable.ic_send) { card?.let(acts::sendBooked) }
    private val goes = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(10) }
    }
    private val booked = ui.row(sendNow, goes).apply {
        // Its words on the card's edge, past the press's own room.
        setPadding(pad - ui.dp(8), 0, pad, 0)
        clipChildren = false
        clipToPadding = false
    }
    // The page's own lines of it, their presses under each, then its own.
    private val lines = ui.column()
    private val presses = PagedPresses(ui).apply { setPadding(pad, 0, pad, 0) }
    private val refused = ui.refused()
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
    private var faces = emptyMap<String, PageFace>()
    private var words = Vocabulary.DEVELOPER
    private val reached = Rect()
    private var opened = false
    // Whether anything stands under the head.
    private var follows = false
    // Whether the age wears a clock's face.
    private var running = false
    // The tray's riders whose corner is a clock, moved on with the card's own.
    private val riderClocks = ArrayList<Pair<BoardCard, TextView>>()

    init {
        orientation = VERTICAL
        // The card's face casts its drop outside the card: the list leaves its children unclipped (BoardView).
        background = ui.cardFace()
        addView(head)
        addView(lines)
        addView(refused, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { setMargins(pad + ui.dp(INDENT), 0, pad, 0) })
        addView(presses)
        addView(lands)
        addView(booked)
        addView(carryOn)
        addView(reactions)
        addView(tray)
        for (piece in listOf(title, age, chip, facts, vouched, failed, evidence, unsent, written, goes)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    // The ring's press is taller than a title of one line: what stands under the title comes up beside the press's foot,
    // which is bare, rather than starting below it.
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        val foot = if (follows) (head.measuredHeight - maxOf(body.measuredHeight, ui.dp(RING_FOOT))).coerceAtLeast(0) else 0
        val margins = head.layoutParams as LayoutParams
        if (margins.bottomMargin == -foot) return
        margins.bottomMargin = -foot
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    // A title of one line with something under it is 36dp of press. What stands under it leaves the card's ground bare
    // beside it (a pill's own row) or over it (a question's words), and the 48 a finger is promised are taken from that;
    // a press standing there keeps its own.
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        val finger = ui.dp(FINGER)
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
        faces = row.faces
        words = row.words
        val face = faces[card.id]
        bindAsk(card, row.ask)
        title.text = if (row.found) titleOf(card) else drawn(card)
        facts.put(face?.facts.takeUnless { row.again })
        bindMarks(face?.marks.orEmpty())
        bindLines(face, row)
        mark.visibility = if (card.autoApprove == null) GONE else VISIBLE
        mark.setImageDrawable(ui.icon(R.drawable.ic_board_bolt, if (card.autoApprove == AutoApproveMark.Own) R.color.accent else R.color.subtle))
        val rest = if (card.status == "landed") R.drawable.ic_check else if (card.keptSeparate == true) R.drawable.ic_branch else null
        rests.visibility = if (rest == null) GONE else VISIBLE
        rests.setImageDrawable(rest?.let { ui.icon(it, if (card.keptSeparate == true) R.color.subtle else R.color.success) })
        bindWords(card, row)
        evidence.visibility = if (row.evidence == null) GONE else VISIBLE
        row.evidence?.let { evidence.text = quoted(it) }
        unsent.visibility = if (row.unsent == null) GONE else VISIBLE
        unsent.text = row.unsent?.let(::drafted)
        lands.visibility = if (offersLand(card)) VISIBLE else GONE
        written.text = written(card)
        landing.setText(words.land)
        landing.contentDescription = "${landing.text}, ${title.text}"
        carryOn.visibility = if (card.continues == true && !card.archived && !row.settled) VISIBLE else GONE
        carryOn.contentDescription = "${carryOn.text}, ${title.text}"
        booked.visibility = if (card.booked != null && !card.archived && !row.settled) VISIBLE else GONE
        sendNow.contentDescription = "${sendNow.text}, ${title.text}"
        bindReactions(card)
        bindTray(card, row)
        bindRing(card, row.tray)
        // The head keeps the card's padding below it only when nothing follows; what follows stands in a 48dp target
        // whose own inset is the gap, and the card ends 13dp under the last plate.
        val asks = ask?.visibility == VISIBLE
        val lands = this.lands.visibility == VISIBLE
        val carries = carryOn.visibility == VISIBLE || booked.visibility == VISIBLE
        val hangs = reactions.visibility == VISIBLE || tray.visibility == VISIBLE
        val says = lines.visibility == VISIBLE || refused.visibility == VISIBLE
        val offers = presses.visibility == VISIBLE
        follows = asks || lands || carries || hangs || says || offers
        body.setPadding(0, ui.dp(TITLE_TOP), pad, if (follows) 0 else pad)
        head.minimumHeight = if (follows) 0 else ui.dp(FINGER)
        // A 32dp plate last (an answer's, Continue, Send now) stands 8dp inside its target: 5 more, and the card ends 13 under it.
        val plateLast = (asks || carries || offers) && !lands && !hangs
        // A line that ends the card has no target's inset under it, so the card keeps its own padding there.
        val lineLast = says && !asks && !lands && !carries && !hangs && !offers
        setPadding(0, 0, 0, if (lineLast) ui.dp(9) else if (plateLast) ui.dp(5) else if (follows) ui.dp(3) else 0)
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

    // The page's lines, whose indent is the title's edge, and what it offers besides.
    private fun bindLines(face: PageFace?, row: BoardRow.Card) {
        val shown = face?.rows.orEmpty()
        lines.visibility = if (shown.isEmpty()) GONE else VISIBLE
        while (lines.childCount > shown.size) lines.removeViewAt(lines.childCount - 1)
        while (lines.childCount < shown.size) lines.addView(PagedLine(ui))
        if (face == null) {
            presses.visibility = GONE
            refused.visibility = GONE
            return
        }
        shown.forEachIndexed { index, line -> bindLine(lines.getChildAt(index) as PagedLine, face, line, row) }
        refused.put(face.failure)
        presses.bind(face.presses, title.text.toString(), waits = face.busy || null in row.waiting) { acts.pressFace(face, it) }
    }

    private fun bindLine(view: PagedLine, face: PageFace, line: PageRow, row: BoardRow.Card) =
        view.bind(line, waits = line.busy || face.busy || line.id in row.waiting, open = { acts.openFace(face, line) }) { acts.pressFace(face, it, line) }

    private fun bindMarks(marks: List<PageFace.Mark>) {
        if (marks == vouching) return
        vouching = marks
        vouched.removeAllViews()
        for (one in marks) {
            vouched.addView(PagedMark(ui, side = 13).apply {
                show(PageMark(one.glyph, one.tone, one.spin))
                layoutParams = LayoutParams(ui.dp(14), ui.dp(14)).apply { setMargins(ui.dp(8), ui.dp(2), 0, 0) }
            })
            if (one.count != null) {
                vouched.addView(ui.text(one.count, Ui.Type.META, R.color.muted).apply { layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(3) } })
            }
        }
    }

    // The ring counts the agents the card started, and is the press that lists them: a finger's height where it is one,
    // or where nothing under the title needs the room.
    private fun bindRing(card: BoardCard, shown: Tray?) {
        opened = shown?.open == true
        ring.show(card.ring, quiet = card.archived, children = shown?.total ?: 0, open = opened)
        val presses = shown?.opens == true
        val height = ui.dp(if (presses) FINGER else RING_FOOT)
        if (ring.layoutParams.height != height) ring.layoutParams = ring.layoutParams.apply { this.height = height }
        ring.setOnClickListener { acts.tray(card.id, finished = false) }
        ring.setOnLongClickListener {
            acts.menu(card)
            true
        }
        ring.background = if (presses) ringPress else null
        ring.isClickable = presses
        ring.isLongClickable = presses
        ring.importantForAccessibility = if (presses) IMPORTANT_FOR_ACCESSIBILITY_YES else IMPORTANT_FOR_ACCESSIBILITY_NO
        ring.contentDescription = shown?.let {
            if (it.working > 0) {
                context.getString(R.string.agents_child_rows_working_count, it.working, it.total)
            } else {
                context.getString(R.string.agents_child_rows_started_count, it.total)
            }
        }
    }

    // The standing's word and how the last turn failed, neither where the title and its age say everything; and the age,
    // a clock while a turn runs.
    private fun bindWords(card: BoardCard, row: BoardRow.Card) {
        val chipped = chipOf(card, row)
        chip.visibility = if (chipped == null) GONE else VISIBLE
        if (chipped != null) {
            ui.say(chip, chipped.text, chipped.tag, glyph = if (chipped.family) R.drawable.ic_board_subagents else chipped.tag.glyph)
        }
        val line = if (row.settled || faces[card.id]?.past == true) null else CardWords.failure(context, card)
        failed.visibility = if (line == null) GONE else VISIBLE
        failed.text = line?.text
        failed.setCompoundDrawablesRelative(line?.let { small(R.drawable.ic_board_alert, if (it.danger) R.color.danger else R.color.warning) }, null, null, null)
        if (running != card.working) {
            running = card.working
            ui.style(age, if (running) RUNNING else Ui.Type.META)
            age.setTextColor(ui.color(if (running) R.color.accent else R.color.subtle))
        }
    }

    // Its own word; else, with nothing of its own to say, that one it started has ended.
    private fun chipOf(card: BoardCard, row: BoardRow.Card): Chip? {
        val face = faces[card.id]
        val own = CardWords.chip(context, card, words)?.takeIf { face?.past != true || it.family }
        if (own == null) return face?.news?.let { Chip(it, lookOf(Standing.Updated).tag, family = true) }
        return own.takeIf { CardWords.chipShown(card, row.ask, row.settled) }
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

    // What was said and who said it, the words it was found by in the content's ink and heavier, and how many more say them.
    private fun quoted(found: Evidence): CharSequence {
        val text = SpannableStringBuilder()
        found.byUser?.let { mine ->
            text.append(context.getString(if (mine) R.string.common_match_line_you else R.string.common_match_line_agent))
            text.setSpan(ForegroundColorSpan(ui.color(if (mine) R.color.content else R.color.subtle)), 0, text.length, SPAN)
            text.append(' ')
        }
        val from = text.length
        text.append(found.text)
        for (mark in found.marks) {
            text.setSpan(ForegroundColorSpan(ui.color(R.color.content)), from + mark.first, from + mark.last + 1, SPAN)
            text.setSpan(Ui.FaceSpan(foundFace), from + mark.first, from + mark.last + 1, SPAN)
        }
        if (found.more > 0) {
            val at = text.length
            text.append("  ").append(context.getString(R.string.common_match_line_more, found.more.toString()))
            text.setSpan(ForegroundColorSpan(ui.color(R.color.subtle)), at, text.length, SPAN)
        }
        return text
    }

    // "Draft: and the tests too", its first word in the accent as the web's lists mark one.
    private fun drafted(words: String): CharSequence {
        val text = SpannableStringBuilder(context.getString(R.string.common_match_line_draft))
        text.setSpan(ForegroundColorSpan(ui.color(R.color.accent)), 0, text.length, SPAN)
        text.setSpan(Ui.FaceSpan(foundFace), 0, text.length, SPAN)
        return text.append(' ').append(words)
    }

    /** Moves the clocks on to [now] without rebinding the rest. */
    override fun tick(now: Long) {
        val card = card ?: return
        age.moveTo(clockOf(card, now))
        card.booked?.let { ages.booked(it, now) }?.takeUnless(goes.text::contentEquals)?.let(goes::setText)
        head.contentDescription = describe(card)
        for ((child, corner) in riderClocks) {
            corner.moveTo(clockOf(child, now))
            (corner.parent as? View)?.contentDescription = "${titleOf(child)}, ${CardWords.status(context, child, words)}, ${corner.text}"
        }
    }

    private fun clockOf(card: BoardCard, now: Long): String = when {
        !card.working -> ages.of(ageOf(card.archivedAt ?: card.answeredAt, now))
        else -> card.startedAt?.let { ages.elapsed((now - it.toLong()) / 1000, most = 1) } ?: context.getString(R.string.ui_status_working)
    }

    private fun describe(card: BoardCard): String {
        val chipped = CardWords.chip(context, card, words)?.text ?: if (card.working) context.getString(R.string.ui_status_working) else CardWords.status(context, card, words)
        val total = card.ring.segments.toInt()
        val checklist = if ((card.checklistTotal ?: 0u) > 0u) "${card.ring.filled}/$total" else null
        val approve = when (card.autoApprove) {
            null -> null
            else -> context.getString(R.string.agents_auto_approve_mark)
        }
        val face = faces[card.id]
        return listOfNotNull(
            titleOf(card),
            chipped,
            face?.news.takeIf { it != chipped },
            face?.facts,
            face?.marks?.joinToString(", ", transform = PageFace.Mark::says)?.ifEmpty { null },
            age.text.takeIf { it.toString() != chipped },
            approve,
            failed.text.takeIf { failed.visibility == VISIBLE && it.toString() != chipped },
            written.text.takeIf { lands.visibility == VISIBLE && it.isNotEmpty() },
            goes.text.takeIf { booked.visibility == VISIBLE },
            evidence.text.takeIf { evidence.visibility == VISIBLE },
            unsent.text.takeIf { unsent.visibility == VISIBLE },
            ask?.takeIf { it.visibility == VISIBLE }?.spoken,
            checklist,
        ).joinToString(", ")
    }

    // Not on work kept separate, which asks nothing of the reader: its menu takes it.
    // Nor where part of it was taken out again: landing it as it is would leave that part missing, and Land again is the page's line.
    private fun offersLand(card: BoardCard) = acts.canShip && !card.archived && card.status == "ready" && card.keptSeparate != true && card.relands != true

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

    private fun bindTray(card: BoardCard, row: BoardRow.Card) {
        val shown = row.tray
        tray.removeAllViews()
        riderClocks.clear()
        val open = shown != null && shown.open && shown.opens
        tray.visibility = if (shown == null || shown.asks.isEmpty() && !open) GONE else VISIBLE
        if (shown == null) return
        for (child in shown.asks) tray.addView(rider(child))
        if (!open) return
        faces[card.id]?.let { face ->
            for (line in shown.beside) tray.addView(PagedLine(ui, pad = ui.dp(8)).also { bindLine(it, face, line, row) })
        }
        for (child in shown.rest) tray.addView(rider(child))
        // With nothing standing over them, the finished ones are what the press asked for, unless a search found more than one.
        val folds = shown.finished.isNotEmpty() && ((row.found && shown.finished.size > 1) || shown.rest.isNotEmpty() || shown.beside.isNotEmpty())
        if (folds) {
            tray.addView(fold(context.getString(R.string.agents_child_rows_finished, shown.finished.size), shown.finishedOpen) { acts.tray(card.id, finished = true) })
        }
        if (!folds || shown.finishedOpen) for (child in shown.finished) tray.addView(rider(child))
    }

    // A row in the tray: the rider's small ring, its title and its corner; a press opens its chat, a long press its menu.
    private fun rider(child: BoardCard): View {
        val ring = RingView(context, sizeDp = 16f).apply { show(child.ring, quiet = child.archived, children = 0) }
        val rides = faces[child.id]?.rides
        val name = ui.text("", Ui.Type.ITEM).apply {
            text = drawn(child)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = ui.dp(8) }
        }
        // What it runs on, which a reader cannot tell from the card over it.
        val runs = ui.text(rides?.says.orEmpty(), Ui.Type.META, R.color.subtle).apply {
            maxLines = 1
            maxWidth = ui.dp(RUNS_WIDTH)
            ellipsize = TextUtils.TruncateAt.END
            visibility = if (rides?.says == null) GONE else VISIBLE
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
        }
        val chipped = CardWords.chip(context, child, words)
        val goes = rides?.end.takeIf { chipped == null && !child.working }
        val corner = ui.tag().apply {
            ui.say(this, chipped?.text ?: goes ?: clockOf(child, System.currentTimeMillis()), chipped?.tag, ink = if (child.working) R.color.accent else R.color.muted)
            if (chipped == null && goes == null) riderClocks += child to this
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
        }
        return ui.row(ring, name, runs, corner).apply {
            minimumHeight = ui.dp(48)
            setPadding(ui.dp(8), 0, ui.dp(8), 0)
            background = ui.ripple()
            isClickable = true
            isLongClickable = true
            contentDescription = listOfNotNull(titleOf(child), rides?.says, chipped?.text ?: CardWords.status(context, child, words), corner.text.takeIf { chipped == null }).joinToString(", ")
            for (piece in listOf(name, runs, corner)) piece.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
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
            accessibilityDelegate = Discloses { open }
            setOnClickListener { toggle() }
        }
    }

    private fun titleOf(card: BoardCard): String =
        faces[card.id]?.title ?: card.title?.takeIf { it.isNotBlank() } ?: context.getString(words.untitledAgent)

    // The name as a list draws it: what it is about strong, what about it quiet, under what that is to the work
    // (`SessionTitle.vue`). The whole sentence is what TalkBack reads.
    private fun drawn(card: BoardCard): CharSequence {
        val short = card.short.takeIf { faces[card.id]?.title == null && !card.title.isNullOrBlank() } ?: return titleOf(card)
        return ui.titled(short)
    }

    // A press that opens and shuts rows, as TalkBack says a disclosure: expanded or collapsed.
    private class Discloses(private val open: () -> Boolean) : AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = android.widget.Button::class.java.name
            info.addAction(if (open()) AccessibilityNodeInfo.AccessibilityAction.ACTION_COLLAPSE else AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND)
        }
    }

    private companion object {
        const val SPAN = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
        /** The least a finger is promised, and a card of one line's height. */
        const val FINGER = 48
        /** From the card's top to the ring's foot: the padding over it and its own height. */
        const val RING_FOOT = Ui.CARD_PADDING + 22
        /** Over the title, so its one line stands level with the ring's middle. */
        const val TITLE_TOP = 15
        /** Between the title and the line under it. */
        const val NOTE_GAP = 4
        /** The most a rider's row gives to what it runs on. */
        const val RUNS_WIDTH = 108
        val RUNNING = Ui.Type.META.weighted(500)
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
