package dev.intentic.app.board

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Paint
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import dev.intentic.app.R
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestArchiveInner
import dev.intentic.app.core.RequestContinueInner
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.RequestReactInner
import dev.intentic.app.core.RequestRestoreInner
import dev.intentic.app.core.RequestSearchAgentsInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.app.web.WebActivity

/**
 * The Agents tab, the signed-in home: the top bar (the open sandbox and how its link stands, which opens the sandbox
 * sheet; search; the moon; the account), a banner when the sandbox asks for something before it opens, and the board's
 * lanes, what waits in other sandboxes at the head of Attention; or, behind the Finished lane's door, the archive in
 * their place. A card's long press is its menu, and a swipe left files it away (or brings it back) with an Undo along the
 * foot. Pulling down asks the platform for the sandboxes again. The shell holds it under the dock and owns the sheets
 * its top bar opens.
 *
 * A waiting card carries its fastest answer ([CardAsk], worked out per board event as an [AskForm]); a press there is
 * held for an Undo along the foot, then sent. The answer sheet ([AnswerSheet]) walks every waiting ask, read ahead with
 * `PendingAsks` ([AskReads]); it and the first read are made after the board's first frame (redesign area 5).
 */
class BoardView(
    private val activity: Activity,
    private val openCard: (BoardCard) -> Unit,
    private val newAgent: () -> Unit,
    private val sandboxes: () -> Unit,
    account: () -> Unit,
    moonPressed: (dev.intentic.app.core.WhenAway) -> Unit,
) : LinearLayout(activity), MenuHost, LaneActs {
    private val ui = Ui(activity)
    private val cards = BoardAdapter(ui, this, this)
    private val menuOf = CardMenu(activity, this)
    private val main = Handler(Looper.getMainLooper())
    private var snapshot = Snapshot()

    // What narrows the board, and the cards its own presses moved before the core's word: filed away (hidden here at
    // once, back if the daemon refused), and the archive while its door is open.
    private var filter = BoardFilter()
    private var trays = TrayState()
    private var hidden = emptySet<String>()
    private var archive: List<BoardCard>? = null
    private var archiveOf: String? = null
    private var archiveOpen = false
    private var boardIds = emptySet<String>()
    private var shown = emptyList<BoardCard>()
    private var elsewhere: BoardRow.Elsewhere? = null
    private var drawnOnce = false
    // The term the daemon has answered for: before it has, a filter that found nothing here has not found nothing.
    private var heard: String? = null
    private var toStart = false

    // How the link stands while it is not up, said once it has taken [LINK_GRACE]: most opens and most blinks are over
    // before a word could be read.
    private val linkLine = LinkLine { offline(activity) }
    private var linkWord: LinkWord? = null
    private var linkSaid = false
    private val sayLink = Runnable {
        linkSaid = true
        header.link(linkWord)
        draw()
    }

    // Redesign area 5 (board answers): what a waiting card answers with, what was answered here, and the sheet.
    private var rows = emptyList<BoardRow>()
    // Answered here, by agent: the request, hidden on its card while the board may still name it.
    private val answered = HashMap<String, String>()
    // Continued here, by agent: as the card stood, until the core moves it.
    private val carried = HashMap<String, Double>()
    private val hold = AnswerHold(ANSWER_UNDO)
    private val sendHeld = Runnable { hold.due(SystemClock.uptimeMillis())?.let(::send) }
    private val reads = AskReads({ BoardAsks.source }) { asksRead() }
    private val answers by lazy(LazyThreadSafetyMode.NONE) { AnswerSheet(activity, SheetAnswers()) }
    private var answersReady = false
    // Whether a question's choices sit on one row of a card, by request and the card's room for them.
    private val fitted = HashMap<String, Boolean>()
    private val choicePaint = ui.paint(Ui.Type.BUTTON, 0)
    private val accentPaint = ui.paint(Ui.Type.BUTTON.weighted(500), 0)
    private val otherWidth by lazy(LazyThreadSafetyMode.NONE) {
        choicePaint.measureText("${activity.getString(R.string.chat_chat_question_card_other)}…") + 2 * ui.dp(8)
    }

    private val header = BoardHeader(ui, sandboxes, account, moonPressed) { query, mine -> filtered(query, mine) }
    private val banner = LinkBanner(activity, ui, asksOnly = true).apply { padForBars(top = false, bottom = false) }
    private val emptyText = ui.body("", muted = true).apply { gravity = Gravity.CENTER }
    private val empty = ui.column(emptyText).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(ui.dp(32), ui.dp(32), ui.dp(32), ui.dp(32))
    }
    private val list = RecyclerView(activity).apply {
        layoutManager = LinearLayoutManager(activity)
        adapter = cards
        // The cards run on under the dock's glass; the list's end is padded by the dock and New agent ([dock]).
        clipToPadding = false
        setPadding(0, ui.dp(4), 0, ui.dp(FAB_ROOM))
        // A word from the board rebinds its cards in place; the default animator would cross-fade each of them.
        itemAnimator = null
        // A card's face casts its drop below and beside it (Ui.cardFace), past its own bounds.
        clipChildren = false
        // One card at a time: a second finger down on another opened both, one conversation over the other.
        isMotionEventSplittingEnabled = false
    }
    private val refresh = SwipeRefreshLayout(activity).apply {
        addView(list)
        setColorSchemeColors(ui.color(R.color.accent))
        setProgressBackgroundColorSchemeColor(ui.color(R.color.overlay))
        setOnRefreshListener {
            Calls.send(Request.RefreshSandboxes) { isRefreshing = false }
        }
    }
    // The web phone board's floating "New agent", over the list's bottom end ([NewAgentPress]).
    private val start = NewAgentPress(ui) { newAgent() }
    private var newAgentUp = false
    // A receipt along the foot (the web's notification lane): what a press did, with its Undo.
    private val receiptText = ui.text("", Ui.Type.ITEM).apply {
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val receiptUndo = ui.button(activity.getString(R.string.ui_action_undo), Ui.Tier.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
    private val receipt = ui.row(receiptText, receiptUndo).apply {
        // Opaque, over the cards it floats on: the overlay's slab, lit, ringed and lifted.
        background = dev.intentic.app.ui.Plate(
            corners = FloatArray(4) { ui.px(14f) },
            colors = intArrayOf(ui.color(R.color.overlay)),
            lip = ui.color(R.color.lip),
            edge = ui.color(R.color.line),
            hair = ui.px(1f),
            shadow = dev.intentic.app.ui.Shadow.of(activity, dev.intentic.app.ui.Lift.RAISED, 14f, ui.night),
        )
        setPadding(ui.dp(16), ui.dp(4), ui.dp(4), ui.dp(4))
        minimumHeight = ui.dp(52)
        visibility = View.GONE
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val hideReceipt = Runnable { showReceipt(false) }

    /** Told each scroll of the list, by how far (positive toward its end) and whether it stands at either end: the dock's. */
    var scrolled: (dy: Int, atStart: Boolean, atEnd: Boolean) -> Unit = { _, _, _ -> }
    // What the dock keeps of the foot, and what is left of it once the dock slides away (the system's bars).
    private var footprint = 0
    private var floor = 0
    private val search = Runnable { searchDaemon() }
    private val ticking = Runnable { tick() }
    // Back shuts the archive, then puts the search away, before it leaves the board; only while the board shows.
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (archiveOpen) closeArchive() else header.closeSearch()
        }
    }

    init {
        orientation = VERTICAL
        addView(header)
        addView(banner)
        // New agent and the receipts float just above the dock, and follow it down as it slides away.
        val above = FrameLayout(activity).apply {
            // The receipt and New agent cast their drops past their bounds.
            clipChildren = false
            clipToPadding = false
            addView(receipt, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM).apply {
                setMargins(ui.dp(12), ui.dp(12), ui.dp(12), ui.dp(FAB_GAP))
            })
            addView(start, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply {
                setMargins(ui.dp(FAB_SIDE), ui.dp(16), ui.dp(FAB_SIDE), ui.dp(FAB_GAP))
            })
            // The layer itself takes no touch: only its receipt and button do.
            isClickable = false
        }
        addView(FrameLayout(activity).apply {
            addView(refresh)
            addView(empty, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            addView(above)
            // A phone on its side has its cutout and its buttons beside the cards. (2026-12-25) They stood under both.
            padForBars(top = false, bottom = false)
        }, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        ItemTouchHelper(Swipe()).attachToRecyclerView(list)
        list.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
                val atStart = !view.canScrollVertically(-1)
                scrolled(dy, atStart, !view.canScrollVertically(1))
                foot()
            }
        })
    }

    /**
     * The dock keeps [footprint] px of the window's foot, over [floor] px of the system's own bars: the list's end is
     * padded so its last card clears the dock and New agent, which stand above it.
     */
    fun dock(footprint: Int, floor: Int) {
        if (footprint == this.footprint && floor == this.floor) return
        this.footprint = footprint
        this.floor = floor
        list.setPadding(list.paddingLeft, list.paddingTop, list.paddingRight, footprint + ui.dp(FAB_ROOM))
        (start.layoutParams as FrameLayout.LayoutParams).bottomMargin = footprint + ui.dp(FAB_GAP)
        (receipt.layoutParams as FrameLayout.LayoutParams).bottomMargin = footprint + ui.dp(FAB_GAP)
        start.requestLayout()
        receipt.requestLayout()
    }

    /** The dock slid [away] of its way off (0 to 1): New agent and the receipt drop with it, to just above the bars. */
    fun docked(away: Float) {
        val drop = away * (footprint + ui.dp(FAB_GAP) - floor - ui.dp(FAB_FLOOR)).coerceAtLeast(0)
        start.translationY = drop
        receipt.translationY = drop
    }

    /** Back to the board's first card, as a press on the picked Agents tab asks. */
    fun toTop() {
        val first = (list.layoutManager as LinearLayoutManager).findFirstVisibleItemPosition()
        // From far down, jumped most of the way first: a smooth scroll over hundreds of cards takes seconds.
        if (first > NEAR_TOP) list.scrollToPosition(NEAR_TOP)
        list.smoothScrollToPosition(0)
    }

    fun render(next: Snapshot) {
        val before = snapshot
        val sandboxChanged = next.open != before.open
        val nextElsewhere = elsewhereOf(next.waiting, next.sandboxes, next.open)
        snapshot = next
        // The moon's hours ride the bar's counts (redesign area 3b): only the moon redraws for them.
        header.away(next.barCounts?.whenAway)
        // A new count for the bar, or a watch that found nothing new, is not the board's: no row is diffed for it.
        if (drawnOnce && !sandboxChanged && next.board === before.board && next.sandboxes === before.sandboxes && next.link == before.link &&
            next.session == before.session && nextElsewhere == elsewhere
        ) {
            return
        }
        elsewhere = nextElsewhere
        drawnOnce = true
        // Another sandbox's link starts its own wait.
        if (sandboxChanged) linkStands(null)
        linkStands(linkLine.next(next.open, next.link))
        if (sandboxChanged) {
            archiveOpen = false
            hidden = emptySet()
            trays = TrayState()
            header.closeSearch()
        }
        header.sandbox(next.openSandbox?.name ?: activity.getString(R.string.sandbox_sandbox_switcher_sandboxes), next.openSandbox?.logo)
        header.picture(dev.intentic.app.shell.pictureOf(next.session))
        if (sandboxChanged) {
            hold.release()?.let(::send)
            answered.clear()
            carried.clear()
            reads.retain(emptySet())
            fitted.clear()
        }
        val byId = next.board.orEmpty().associateBy { it.id }
        answered.entries.removeAll { (agent, request) -> !stillAnswered(byId[agent], request) }
        carried.entries.removeAll { (agent, stood) -> byId[agent]?.let { it.continues == true && it.updatedAt == stood } != true }
        val ids = byId.keys
        // Something left the board (filed away here or on another screen): the archive's count moved with it.
        val left = boardIds.any { it !in ids }
        boardIds = ids
        hidden = hidden.filterTo(HashSet()) { it in ids }
        if (next.open != null && (next.open != archiveOf || left)) loadArchive()
        header.shared(shared(next))
        draw()
        banner.render(next)
        readAhead()
        if (answersReady) answers.refresh()
    }

    // Anyone but the reader can hold work here (the web's `sharedAccess`): a sandbox shared with them, or one where
    // somebody else owns a card.
    private fun shared(next: Snapshot): Boolean {
        val me = email()
        val role = next.openSandbox?.role
        return (role != null && role != "owner") || next.board.orEmpty().any { it.owner != null && !it.owner.equals(me, ignoreCase = true) }
    }

    private fun email(): String? = (snapshot.session as? SessionState.SignedIn)?.content?.email

    private fun draw() {
        val board = snapshot.board?.filter { it.id !in hidden }
        val rows = if (archiveOpen) {
            archiveRows(archive.orEmpty(), filter, trays)
        } else {
            boardRows(board.orEmpty(), filter, trays, archive?.size, elsewhere).map { row ->
                if (row !is BoardRow.Card) return@map row
                val settled = answered[row.card.id]
                row.copy(ask = askForm(row.card, settled, reads.words(row.card), ::fits), settled = settled != null || row.card.id in carried)
            } + archiveHits(archive.orEmpty(), filter, trays)
        }
        this.rows = rows
        shown = if (archiveOpen) archive.orEmpty() else board.orEmpty()
        cards.submitList(rows) {
            // Owed until rows are up: a list given another before its own was worked out never says it is, and closing
            // the search draws twice. (2026-12-25) The board came back scrolled to whatever the search had found.
            if (toStart) {
                toStart = false
                list.scrollToPosition(0)
            }
            revealOwed()
            // What was drawn may have ended the list's scroll, with none said.
            list.post(::foot)
        }
        header.searchable(snapshot.open != null && (board.orEmpty().isNotEmpty() || archiveOpen || header.searching))
        backOn()
        val found = if (filter.searching) matchCount(if (archiveOpen) shown else shown + archive.orEmpty(), filter) else 0
        val asking = filter.searching && heard != filter.term
        header.matches(found.takeIf { filter.searching && !(asking && it == 0) })
        // What waits in other sandboxes is not this one's work: without a card of its own the board still says so.
        // (2026-12-25) One line of theirs left it saying only "Finished", over an empty screen.
        val drawn = rows.any { it is BoardRow.Card }
        val words = if (drawn) null else emptyWords(asking)
        empty.visibility = if (words == null) View.GONE else View.VISIBLE
        emptyText.text = words.orEmpty()
        foot()
        scheduleTick()
    }

    // What stands in for the cards where there are none; null where nothing is owed: an empty archive's heading says all
    // there is, and a sandbox that opens as fast as most do has its cards up before a word would be read.
    private fun emptyWords(asking: Boolean): String? = when {
        snapshot.open == null -> activity.getString(R.string.sandbox_use_sandbox_liveness_no_sandbox_selected)
        snapshot.board == null -> linkWord?.takeIf { linkSaid }?.say(activity, snapshot.openSandbox?.name.orEmpty())
        filter.searching -> activity.getString(R.string.agents_agents_view_no_agent_yours_mentions, filter.term).takeUnless { asking }
        archiveOpen -> null
        else -> activity.getString(R.string.agents_agents_view_no_agents_working_start)
    }

    private fun linkStands(word: LinkWord?) {
        if (word == linkWord) return
        val before = linkWord
        linkWord = word
        if (word == null) {
            main.removeCallbacks(sayLink)
            linkSaid = false
            header.link(null)
        } else if (linkSaid) {
            header.link(word)
        } else if (before == null) {
            main.postDelayed(sayLink, LINK_GRACE)
        }
    }

    private fun filtered(query: String, mine: Boolean) {
        val before = filter
        filter = filter.copy(query = query, mine = if (mine) email() else null)
        if (before.term != filter.term) {
            filter = filter.copy(hits = emptyMap())
            heard = null
            toStart = true
            main.removeCallbacks(search)
            if (filter.searching) main.postDelayed(search, SEARCH_PAUSE)
        }
        draw()
    }

    // The daemon's tier of the filter: what either side said in the chats, the archive's too (`useAgentFilter.ts`).
    private fun searchDaemon() {
        val asked = filter.term
        if (!filter.searching) return
        Calls.send(Request.SearchAgents(RequestSearchAgentsInner(query = asked, matchCase = false))) { outcome ->
            if (filter.term != asked) return@send
            heard = asked
            if (outcome is Outcome.AgentHits) filter = filter.copy(hits = outcome.content.hits.associate { it.id to it.snippet })
            draw()
        }
    }

    private fun loadArchive() {
        val sandbox = snapshot.open ?: return
        archiveOf = sandbox
        Calls.send(Request.ArchivedAgents) { outcome ->
            if (outcome is Outcome.Cards && snapshot.open == sandbox) {
                archive = outcome.content.cards
                draw()
            }
        }
    }

    // --- The card's presses (CardActs, MenuHost) ---------------------------------------------------------------------

    override val canShip: Boolean get() = SandboxSheet.atLeast(snapshot.openSandbox?.role, "maintainer")

    override val canAutoApprove: Boolean get() = canShip

    override fun open(card: BoardCard) {
        // The conversation reads the card's asks itself: an answer still held goes first.
        hold.release()?.let(::send)
        openCard(card)
    }

    override fun menu(card: BoardCard) = menuOf.show(card)

    override fun land(card: BoardCard) = menuOf.confirmLand(card)

    override fun react(card: BoardCard, emoji: String, on: Boolean) {
        Calls.send(Request.React(RequestReactInner(agent = card.id, emoji = emoji, on = on))) { outcome ->
            (outcome as? Outcome.Failed)?.let { say(it.content.message) }
        }
    }

    override fun tray(host: String, finished: Boolean) {
        trays = if (finished) {
            trays.copy(finished = if (host in trays.finished) trays.finished - host else trays.finished + host)
        } else {
            trays.copy(open = if (host in trays.open) trays.open - host else trays.open + host)
        }
        draw()
    }

    /** Files cards away at once, back on the board if the daemon refused; the receipt's Undo brings them back. */
    override fun archive(ids: List<String>) {
        if (ids.isEmpty()) return
        hidden = hidden + ids
        draw()
        Calls.send(Request.Archive(RequestArchiveInner(agents = ids))) { outcome ->
            if (outcome is Outcome.Failed) {
                hidden = hidden - ids.toSet()
                draw()
                say(
                    when (outcome.content.code) {
                        "ARCHIVE_REFUSED" -> activity.getString(R.string.agents_use_agents_archive_refused_one, outcome.content.message)
                        "NOTHING_TO_ARCHIVE" -> activity.getString(R.string.agents_use_agents_archive_nothing_to_archive)
                        else -> activity.getString(R.string.agents_use_agents_archive_couldnt_archive)
                    },
                )
                return@send
            }
            loadArchive()
            say(activity.resources.getQuantityString(R.plurals.agents_use_agents_archive_archived_count, ids.size, ids.size)) { restore(ids) }
        }
    }

    override fun archiveCard(card: BoardCard, cancelled: () -> Unit) {
        val riders = snapshot.board.orEmpty().filter { it.host == card.id }.map { it.id }
        if (riders.isEmpty()) {
            archive(listOf(card.id))
            return
        }
        val title = card.title?.takeIf { it.isNotBlank() } ?: activity.getString(R.string.agents_agent_status_untitled_agent)
        val all = listOf(card.id) + riders
        android.app.AlertDialog.Builder(activity)
            .setTitle(activity.resources.getQuantityString(R.plurals.agents_agents_view_archive_family, riders.size, title, riders.size))
            .setMessage(R.string.agents_agents_view_archive_family_kept)
            .setNegativeButton(R.string.ui_action_cancel) { _, _ -> cancelled() }
            .setOnCancelListener { cancelled() }
            .setPositiveButton(activity.resources.getQuantityString(R.plurals.agents_agents_view_archive_with_subagents, all.size, all.size)) { _, _ -> archive(all) }
            .show()
    }

    override fun restore(ids: List<String>) {
        if (ids.isEmpty()) return
        archive = archive?.filter { it.id !in ids }
        draw()
        Calls.send(Request.Restore(RequestRestoreInner(agents = ids))) { outcome ->
            (outcome as? Outcome.Failed)?.let { say(it.content.message) }
            loadArchive()
        }
    }

    override fun say(text: String, undo: (() -> Unit)?) {
        // The receipt over an answer's Undo takes that Undo away: the answer goes now.
        hold.release()?.let(::send)
        receipt(text, undo, if (undo == null) RECEIPT else RECEIPT_WITH_UNDO)
    }

    private fun showReceipt(on: Boolean) {
        receipt.visibility = if (on) View.VISIBLE else View.GONE
        foot()
    }

    private fun receipt(text: String, undo: (() -> Unit)?, shown: Long) {
        main.removeCallbacks(hideReceipt)
        receiptText.text = text
        receiptUndo.visibility = if (undo == null) View.GONE else View.VISIBLE
        receiptUndo.setOnClickListener {
            showReceipt(false)
            undo?.invoke()
        }
        showReceipt(true)
        main.postDelayed(hideReceipt, shown)
    }

    // --- A waiting card's answers (redesign area 5) ------------------------------------------------------------------

    // A question's choices on one row of a card: measured once per request and room, when the board is worked out.
    private fun fits(ask: BoardAsk): Boolean {
        val width = list.width.takeIf { it > 0 } ?: activity.resources.displayMetrics.widthPixels
        val room = width - 2 * ui.dp(12) - 2 * ui.dp(Ui.CARD_PADDING)
        return fitted.getOrPut("${ask.requestId}:$room") {
            val accent = accentOf(ask.options)
            val widths = ask.options.mapIndexed { index, option ->
                (if (index == accent) accentPaint else choicePaint).measureText(option.shown ?: option.label) + 2 * ui.dp(14)
            }
            fitsOneRow(widths, otherWidth, ui.dp(8).toFloat(), room.toFloat())
        }
    }

    /** A card's own press: its ask leaves the card at once, and the answer goes once the receipt's Undo has gone. */
    override fun answer(card: BoardCard, request: String, answer: CardAnswer, said: Int) {
        answered[card.id] = request
        hold.hold(card.id, request, answer, SystemClock.uptimeMillis())?.let(::send)
        draw()
        receipt(activity.getString(said), {
            if (hold.undo(request) != null && answered[card.id] == request) {
                answered.remove(card.id)
                draw()
            }
        }, ANSWER_UNDO)
        main.removeCallbacks(sendHeld)
        main.postDelayed(sendHeld, ANSWER_UNDO)
    }

    override fun sheet(card: BoardCard, ownWords: Boolean) {
        hold.release()?.let(::send)
        answers.show(card, ownWords)
    }

    /** Continue: the press leaves the card at once, and is back on it with the reason if the sandbox refused. */
    override fun carryOn(card: BoardCard) {
        carried[card.id] = card.updatedAt
        draw()
        Calls.send(Request.Continue(RequestContinueInner(card.id))) { outcome ->
            if (outcome !is Outcome.Failed) return@send
            carried.remove(card.id)
            draw()
            say(outcome.content.message)
        }
    }

    private fun send(held: Held) {
        reads.answered(held.agent, held.request)
        BoardAsks.source.answer(held.answer) { failed ->
            if (failed == null) return@answer
            // Refused: the ask is back on its card, and the receipt says why.
            if (answered[held.agent] == held.request) answered.remove(held.agent)
            draw()
            say(failed)
        }
    }

    // Every card that waits on the reader, in the board's order: each card, then the riders calling through it.
    private fun waiting(): List<BoardCard> =
        if (archiveOpen) {
            emptyList()
        } else {
            rows.filterIsInstance<BoardRow.Card>().flatMap { row -> listOf(row.card) + row.tray?.asks.orEmpty() }
                .filter { waits(it, answered[it.id]) }
        }

    // Waiting cards' asks read one after another, once the board has drawn: first those whose card has no words of its
    // own to show (an offer, a hand-off), then the first few, which the sheet opens on.
    private fun readAhead() {
        if (!answersReady) return
        val cards = waiting()
        val wanted = cards.filter { it.ask == null }.take(READ_AHEAD) + cards.take(READ_AHEAD)
        val next = wanted.firstOrNull { reads.of(it) == null && it.ask?.inline != true } ?: return
        reads.want(next) { asks -> if (asks != null) readAhead() }
    }

    private fun asksRead() {
        draw()
        if (answersReady) answers.refresh()
    }

    // An inline question is all there on the card: the sheet draws it whole before any read.
    private fun standIn(card: BoardCard): AskCard? {
        val ask = card.ask?.takeIf { it.kind == CardRowKind.Question && it.inline } ?: return null
        val question = CardQuestion(question = ask.title, multiSelect = false, options = ask.options)
        return AskCard(
            index = 0u,
            card = CardRow(kind = CardRowKind.Question, requestId = ask.requestId, pending = true, questions = listOf(question)),
            label = ask.title,
            alwaysAsks = false,
        )
    }

    /** The answer sheet's way into the board. */
    private inner class SheetAnswers : SheetHost {
        override fun items(): List<SheetItem> =
            waiting().flatMap { card ->
                val read = reads.of(card)
                when {
                    read == null -> listOf(SheetItem(card, standIn(card)))
                    else -> read.filter { it.card.requestId != answered[card.id] }.map { SheetItem(card, it) }
                }
            }

        override fun want(card: BoardCard) = reads.want(card)

        override fun answer(item: SheetItem, answer: CardAnswer, done: (failed: String?) -> Unit) {
            val request = item.ask?.card?.requestId ?: return
            answered[item.card.id] = request
            reads.answered(item.card.id, request)
            draw()
            BoardAsks.source.answer(answer) { failed ->
                if (failed != null && answered[item.card.id] == request) {
                    answered.remove(item.card.id)
                    draw()
                }
                done(failed)
            }
        }

        override fun openChat(card: BoardCard) = open(card)

        override fun openPage(card: BoardCard, pageId: String) =
            WebActivity.open(activity, WebActivity.onSandbox("/agents/${Uri.encode(card.id)}/pages/${Uri.encode(pageId)}", snapshot.open))

        override fun openTerminal(requestId: String) =
            WebActivity.open(activity, WebActivity.onSandbox("/terminal?help=${Uri.encode(requestId)}", snapshot.open))
    }

    // After the board's first frame, while the main thread is idle: the sheet's window and first page, and the first
    // waiting cards' asks read.
    private fun prepareAnswers() {
        post {
            Looper.myQueue().addIdleHandler {
                answers.prepare()
                answersReady = true
                readAhead()
                false
            }
        }
    }

    // --- The lanes' presses (LaneActs) -------------------------------------------------------------------------------

    override fun openArchive() {
        archiveOpen = true
        trays = TrayState()
        loadArchive()
        draw()
        list.scrollToPosition(0)
    }

    override fun closeArchive() {
        archiveOpen = false
        draw()
    }

    override fun showElsewhere(sandbox: String?) =
        if (sandbox == null) sandboxes() else Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox)))

    // Clear files away every finished card the lane shows that may go (`clearable`), in one press with one Undo.
    override fun clearFinished() {
        val ids = boardRows(snapshot.board.orEmpty().filter { it.id !in hidden }, filter.copy(query = ""), trays)
            .filterIsInstance<BoardRow.Card>()
            .filter { it.card.lane == BoardLane.Finished && it.card.clearable }
            .map { it.card.id }
        archive(ids)
    }

    // --- The clocks ------------------------------------------------------------------------------------------------

    private fun tick() {
        cards.tick(System.currentTimeMillis())
        scheduleTick()
    }

    // Each clock is moved on the moment it would change, rather than once a minute from whenever the board opened (which
    // left an age up to a minute behind the web's): a running turn's elapsed time at its next second, an age at its next
    // minute, hour or day.
    private fun scheduleTick() {
        main.removeCallbacks(ticking)
        if (!isAttachedToWindow || windowVisibility != VISIBLE || !isShown) return
        // allow(product-polling): the cards say how long each agent has run or rested, a display of elapsed time; ticks only while the board is on screen, at the moment a clock changes
        main.postDelayed(ticking, nextTick(shown, System.currentTimeMillis()))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        (activity as? ComponentActivity)?.onBackPressedDispatcher?.addCallback(back)
        scheduleTick()
        if (!answersReady) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) viewTreeObserver.registerFrameCommitCallback(::prepareAnswers) else prepareAnswers()
        }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        // A card's room for its choices moved with the screen's width.
        if (w != oldw && drawnOnce) post { draw() }
    }

    // The app in the background, or another screen over the board: its clocks stop, and are put right at once when it
    // is back, rather than ticking for nobody.
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        // Out of sight, an answer's Undo is too: it goes now.
        if (visibility != VISIBLE) hold.release()?.let(::send)
        main.removeCallbacks(ticking)
        if (visibility == VISIBLE && isAttachedToWindow) tick()
    }

    // Another tab over the board: its clocks stop and its Back stands aside, and are put right at once when it is back.
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (!isVisible) hold.release()?.let(::send)
        main.removeCallbacks(ticking)
        if (isVisible && isAttachedToWindow && windowVisibility == VISIBLE) tick()
        backOn()
    }

    private fun backOn() {
        back.isEnabled = isShown && (archiveOpen || header.searching)
    }

    override fun onDetachedFromWindow() {
        hold.release()?.let(::send)
        main.removeCallbacks(sendHeld)
        if (answersReady) answers.dismiss()
        main.removeCallbacks(ticking)
        main.removeCallbacks(search)
        main.removeCallbacks(hideReceipt)
        main.removeCallbacks(sayLink)
        back.remove()
        super.onDetachedFromWindow()
    }

    // Swipe left: Archive, or Restore in the archive (`cardSwipe.ts`), with the receipt's Undo. Close is the web's for
    // a card no daemon registered, which the native board never draws.
    private inner class Swipe : ItemTouchHelper.SimpleCallback(0, ItemTouchHelper.LEFT) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val words = ui.paint(Ui.Type.ITEM, ui.color(R.color.fill_content)).apply { textAlign = Paint.Align.RIGHT }

        override fun onMove(view: RecyclerView, from: RecyclerView.ViewHolder, to: RecyclerView.ViewHolder) = false

        override fun getSwipeDirs(view: RecyclerView, holder: RecyclerView.ViewHolder): Int {
            val card = cards.cardAt(holder.bindingAdapterPosition)?.card ?: return 0
            return if (card.archived || card.canArchive) ItemTouchHelper.LEFT else 0
        }

        override fun onSwiped(holder: RecyclerView.ViewHolder, direction: Int) {
            val card = cards.cardAt(holder.bindingAdapterPosition)?.card ?: return
            // Either takes the card off this list at once, and a refusal, or a family the reader chose to keep, puts it
            // back as a fresh row: nothing is left swiped out.
            if (card.archived) {
                restore(listOf(card.id))
                return
            }
            hidden = hidden + card.id
            draw()
            archiveCard(card) {
                hidden = hidden - card.id
                draw()
            }
        }

        override fun onChildDraw(canvas: Canvas, view: RecyclerView, holder: RecyclerView.ViewHolder, dx: Float, dy: Float, state: Int, active: Boolean) {
            val card = cards.cardAt(holder.bindingAdapterPosition)?.card
            val item = holder.itemView
            if (card != null && dx < 0) {
                paint.color = ui.color(R.color.primary_fill)
                val radius = ui.px(Ui.CARD_RADIUS)
                canvas.drawRoundRect(item.right + dx, item.top.toFloat(), item.right.toFloat(), item.bottom.toFloat(), radius, radius, paint)
                words.color = ui.color(R.color.fill_content)
                val label = activity.getString(if (card.archived) R.string.ui_action_restore else R.string.agents_agents_view_archive)
                canvas.drawText(label, item.right - ui.dp(20).toFloat(), item.top + item.height / 2f - (words.descent() + words.ascent()) / 2f, words)
            }
            super.onChildDraw(canvas, view, holder, dx, dy, state, active)
        }
    }

    // --- Redesign area 6: the New agent sheet over the board -----------------------------------------------------------

    private var revealing: String? = null

    /** The board's New agent shown, or hidden while the sheet is up over it. */
    fun newAgentShown(shown: Boolean) {
        newAgentUp = !shown
        foot()
    }

    // The foot's two things on one row. New agent is there while it can start one and nothing else is being done here (a
    // search, the archive, its own sheet), in words while the list stands at its start; scrolled, or beside a receipt,
    // it is its plus alone and covers a card's corner rather than its answers.
    private fun foot() {
        val shown = snapshot.open != null && !header.searching && !archiveOpen && !newAgentUp
        start.show(shown, wide = !list.canScrollVertically(-1) && receipt.visibility != View.VISIBLE)
        val margins = receipt.layoutParams as FrameLayout.LayoutParams
        val end = ui.dp(if (shown) FAB_SIDE + NewAgentPress.SIDE + FAB_BESIDE else 12)
        if (margins.marginEnd == end) return
        margins.marginEnd = end
        receipt.requestLayout()
    }

    /** [agent]'s card brought into view, its lane's title over it, once the list holds it (now, or as it comes). */
    fun reveal(agent: String) {
        if (archiveOpen) closeArchive()
        if (filter.searching) header.closeSearch()
        revealing = agent
        revealOwed()
    }

    private fun revealOwed() {
        val agent = revealing ?: return
        val at = cards.currentList.indexOfFirst { it is BoardRow.Card && it.card.id == agent }
        if (at < 0) return
        revealing = null
        val scroller = object : androidx.recyclerview.widget.LinearSmoothScroller(activity) {
            override fun getVerticalSnapPreference(): Int = SNAP_TO_START
        }
        // The lane's title just above it, when it is the lane's first card.
        scroller.targetPosition = if (at > 0 && cards.currentList[at - 1] is BoardRow.Lane) at - 1 else at
        list.layoutManager?.startSmoothScroll(scroller)
    }

    /** Where on the screen the Active lane's title is, or the list's top when it is out of view. */
    fun activeTop(): Int? {
        val at = cards.currentList.indexOfFirst { it is BoardRow.Lane && it.lane == BoardLane.Active }
        val view = list.findViewHolderForAdapterPosition(at)?.itemView ?: list
        return IntArray(2).also(view::getLocationOnScreen)[1]
    }

    private companion object {
        /** How long a link may take before the bar says it is not up. */
        const val LINK_GRACE = 1_200L
        /** Between the dock's top and New agent's foot. */
        const val FAB_GAP = 12
        /** Under New agent while the dock is away, over the system's bars. */
        const val FAB_FLOOR = 16
        /** New agent's height and the gaps either side of it: room the list's end keeps over the dock. */
        const val FAB_ROOM = 76
        /** New agent's own margin at the screen's end, and the gap between it and a receipt. */
        const val FAB_SIDE = 16
        const val FAB_BESIDE = 10
        /** How far from the top a press on Agents jumps before it scrolls the rest. */
        const val NEAR_TOP = 12
        const val SEARCH_PAUSE = 150L
        const val RECEIPT = 4_000L
        const val RECEIPT_WITH_UNDO = 8_000L
        /** How long a card's answer waits, its Undo along the foot, before it goes. */
        const val ANSWER_UNDO = 5_000L
        /** How many waiting cards' asks are read ahead of the sheet. */
        const val READ_AHEAD = 4
    }
}

/** How long until the first of [cards]' clocks changes: a running turn's at its next second, an age at its next unit. */
fun nextTick(cards: List<BoardCard>, now: Long): Long {
    val second = 1_000L
    val minute = 60_000L
    val hour = 60 * minute
    val day = 24 * hour
    var soonest = minute
    for (card in cards) {
        val started = card.startedAt
        val wait = if (card.working && started != null) {
            second - Math.floorMod(now - started.toLong(), second)
        } else {
            val age = now - (card.archivedAt ?: card.answeredAt).toLong()
            val unit = when {
                age < hour -> minute
                age < day -> hour
                age < 7 * day -> day
                else -> continue
            }
            unit - Math.floorMod(age, unit)
        }
        soonest = minOf(soonest, wait)
    }
    // A hair past the boundary, so the clock reads the new value rather than the old one a millisecond early.
    return soonest + 20
}
