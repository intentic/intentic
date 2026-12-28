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
import androidx.core.view.children
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import dev.intentic.app.R
import dev.intentic.app.conversation.whyUnanswered
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.Calls
import dev.intentic.app.core.DraftCard
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestArchiveInner
import dev.intentic.app.core.RequestContinueInner
import dev.intentic.app.core.RequestKeepDraftInner
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.RequestReactInner
import dev.intentic.app.core.RequestRestoreInner
import dev.intentic.app.core.RequestSearchAgentsInner
import dev.intentic.app.core.RequestSendBookedInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Pool
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.app.ui.showOverSandbox
import dev.intentic.app.usage.Allowances
import dev.intentic.app.usage.Gauge
import dev.intentic.app.usage.UsageSheet
import dev.intentic.app.web.WebActivity

/**
 * The Agents tab, the signed-in home: the top bar (the open sandbox and how its link stands, which opens the sandbox
 * sheet; search; the moon; the account), a banner when the sandbox asks for something before it opens, and the board's
 * lanes under what the accounts have left ([dev.intentic.app.usage.UsageStrip]), what waits in other sandboxes at the
 * head of Attention, the messages kept for new agents after it; or, behind the Finished lane's door, the archive in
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
    private val sandboxes: () -> Unit,
    account: () -> Unit,
    moonPressed: (dev.intentic.app.core.WhenAway) -> Unit,
    private val writeOn: (DraftCard) -> Unit,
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
    // How many pages of its folded cards each lane's foot has been pressed for.
    private var pages = emptyMap<BoardLane, Int>()
    private var hidden = emptySet<String>()
    private var archive: List<BoardCard>? = null
    private var archiveOf: String? = null
    private var archiveOpen = false
    private var boardIds = emptySet<String>()
    private var shown = emptyList<BoardCard>()
    private var elsewhere: BoardRow.Elsewhere? = null
    private var usage = emptyList<Gauge>()
    // Discarded here, gone from the list before the core says so.
    private var discarded = emptySet<String>()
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
    // Continued or sent on here, by agent: as the card stood, until the core moves it.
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
    private val emptyText = ui.body("").apply {
        gravity = Gravity.CENTER
        ui.onGround(this)
    }
    private val empty = ui.column(emptyText).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(ui.dp(32), ui.dp(32), ui.dp(32), ui.dp(32))
    }
    private val list = RecyclerView(activity).apply {
        layoutManager = LinearLayoutManager(activity)
        adapter = cards
        // The cards run on under the dock's glass; the list's end is padded by it ([dock]).
        clipToPadding = false
        setPadding(0, ui.dp(4), 0, ui.dp(LAST_GAP))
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

    // Sunset's picture under everything here, and its light, looked for once the cards stand still.
    private val dusk = ui.dusk(this)
    private val lighting = Runnable {
        val window = rootView
        if (isShown && window.height > 0) dusk?.light(Pool.between(plates(), window.width.toFloat(), window.height.toFloat()))
    }

    /** Told as the list is drawn at another place, by how far it was scrolled (0 for rows laid out anew): the dock's. */
    var scrolled: (dy: Int) -> Unit = {}

    /** A new agent can be asked for over the board: a sandbox is open, and nothing else is being done here (a search, the archive). */
    val asks: Boolean get() = snapshot.open != null && !header.searching && !archiveOpen

    /** Told as [asks] may have changed: the dock's too, whose line asks. */
    var asksChanged: () -> Unit = {}
    // What the dock keeps of the window's foot.
    private var footprint = 0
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
        background = dusk
        addView(header)
        addView(banner)
        // The receipts float just above the dock.
        val above = FrameLayout(activity).apply {
            // A receipt casts its drop past its bounds.
            clipChildren = false
            clipToPadding = false
            addView(receipt, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM).apply {
                setMargins(ui.dp(12), ui.dp(12), ui.dp(12), ui.dp(RECEIPT_GAP))
            })
            // The layer itself takes no touch: only its receipt does.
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
                scrolled(dy)
                if (dusk != null) lightSoon()
            }
        })
        if (dusk != null) list.addOnLayoutChangeListener { _, _, top, _, foot, _, _, _, _ ->
            lightSoon()
            // The words of an empty board stand in the picture's dark sky, over its horizon.
            empty.translationY = (top - foot) * SKY
        }
    }

    private fun lightSoon() {
        main.removeCallbacks(lighting)
        main.postDelayed(lighting, LIGHT_SETTLE_MS)
    }

    // Where the cards stand, from the window's top: what hides the picture.
    private fun plates(): List<Pair<Float, Float>> {
        val at = IntArray(2)
        list.getLocationInWindow(at)
        return list.children.filter { it is Clocked }.map { (at[1] + it.top).toFloat() to (at[1] + it.bottom).toFloat() }.toList()
    }

    /** The dock keeps [footprint] px of the window's foot: the list's end is padded so its last card clears it. */
    fun dock(footprint: Int) {
        if (footprint == this.footprint) return
        this.footprint = footprint
        list.setPadding(list.paddingLeft, list.paddingTop, list.paddingRight, footprint + ui.dp(LAST_GAP))
        (receipt.layoutParams as FrameLayout.LayoutParams).bottomMargin = footprint + ui.dp(RECEIPT_GAP)
        receipt.requestLayout()
    }

    internal fun fromShortcut() {
        revealing = null
        draftsBefore = null
        header.closeSearch()
        if (archiveOpen) closeArchive()
        list.scrollToPosition(0)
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
        val nextUsage = if (next.usages === before.usages && !sandboxChanged) usage else Allowances.gauges(next.usage)
        snapshot = next
        // The moon's hours ride the bar's counts (redesign area 3b): only the moon redraws for them.
        header.away(next.barCounts?.whenAway)
        // A new count for the bar, or a watch that found nothing new, is not the board's: no row is diffed for it.
        if (drawnOnce && !sandboxChanged && next.board === before.board && next.sandboxes === before.sandboxes && next.link == before.link &&
            next.session == before.session && nextElsewhere == elsewhere && nextUsage == usage && next.drafts === before.drafts && next.words == before.words
        ) {
            return
        }
        elsewhere = nextElsewhere
        usage = nextUsage
        drawnOnce = true
        discarded = discarded.filterTo(HashSet()) { agent -> next.fresh.any { it.agent == agent } }
        // Another sandbox's link starts its own wait.
        if (sandboxChanged) linkStands(null)
        linkStands(linkLine.next(next.open, next.link))
        if (sandboxChanged) {
            // The diff can keep a shared lane heading in sight halfway down the new sandbox's board.
            toStart = true
            archiveOpen = false
            hidden = emptySet()
            draftsBefore = null
            trays = TrayState()
            pages = emptyMap()
            header.closeSearch()
        }
        header.sandbox(next.openSandbox?.name ?: activity.getString(R.string.sandbox_sandbox_switcher_sandboxes), next.openSandbox?.logo)
        header.picture(dev.intentic.app.shell.pictureOf(next.session))
        if (sandboxChanged) {
            hold.release()?.let(::send)
            answered.clear()
            carried.clear()
            reads.forget()
            fitted.clear()
        }
        val byId = next.board.orEmpty().associateBy { it.id }
        answered.entries.removeAll { (agent, request) -> !stillAnswered(byId[agent], request) }
        carried.entries.removeAll { (agent, stood) -> byId[agent]?.let { (it.continues == true || it.booked != null) && it.updatedAt == stood } != true }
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
        val drafts = if (archiveOpen) emptyList() else snapshot.fresh.filter { it.agent !in discarded }
        val unsent = snapshot.unsent.associate { it.agent to it.said() }
        val said = snapshot.words
        val rows = if (archiveOpen) {
            archiveRows(archive.orEmpty(), filter, trays)
        } else {
            boardRows(board.orEmpty(), filter, trays, archive?.size, elsewhere, drafts, usage, pages, unsent.keys).map { row ->
                if (row !is BoardRow.Card) return@map row
                val settled = answered[row.card.id]
                row.copy(
                    ask = askForm(row.card, settled, reads.words(row.card), ::fits),
                    settled = settled != null || row.card.id in carried,
                    unsent = unsent[row.card.id],
                )
            } + archiveHits(archive.orEmpty(), filter, trays)
        }.map { if (it is BoardRow.Card) it.copy(words = said) else it }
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
        }
        header.searchable(snapshot.open != null && (board.orEmpty().isNotEmpty() || drafts.isNotEmpty() || archiveOpen || header.searching))
        backOn()
        val found = if (filter.searching) matchCount(if (archiveOpen) shown else shown + archive.orEmpty(), filter, drafts) else 0
        val asking = filter.searching && heard != filter.term
        header.matches(found.takeIf { filter.searching && !(asking && it == 0) })
        // What waits in other sandboxes is not this one's work: without a card of its own the board still says so.
        // (2026-12-25) One line of theirs left it saying only "Finished", over an empty screen.
        val drawn = rows.any { it is BoardRow.Card || it is BoardRow.Draft }
        val words = if (drawn) null else emptyWords(asking)
        empty.visibility = if (words == null) View.GONE else View.VISIBLE
        emptyText.text = words.orEmpty()
        asksChanged()
        scheduleTick()
    }

    // What stands in for the cards where there are none; null where nothing is owed: an empty archive's heading says all
    // there is, and a sandbox that opens as fast as most do has its cards up before a word would be read.
    private fun emptyWords(asking: Boolean): String? = when {
        snapshot.open == null -> activity.getString(R.string.sandbox_use_sandbox_liveness_no_sandbox_selected)
        snapshot.board == null -> linkWord?.takeIf { linkSaid }?.say(activity, snapshot.openSandbox?.name.orEmpty())
        filter.searching -> activity.getString(R.string.agents_agents_view_no_agent_yours_mentions, filter.term).takeUnless { asking }
        archiveOpen -> null
        else -> activity.getString(snapshot.words.laneActiveEmpty)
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
        val title = card.title?.takeIf { it.isNotBlank() } ?: activity.getString(snapshot.words.untitledAgent)
        val all = listOf(card.id) + riders
        android.app.AlertDialog.Builder(activity)
            .setTitle(activity.resources.getQuantityString(R.plurals.agents_agents_view_archive_family, riders.size, title, riders.size))
            .setMessage(R.string.agents_agents_view_archive_family_kept)
            .setNegativeButton(R.string.ui_action_cancel) { _, _ -> cancelled() }
            .setOnCancelListener { cancelled() }
            .setPositiveButton(activity.resources.getQuantityString(R.plurals.agents_agents_view_archive_with_subagents, all.size, all.size)) { _, _ -> archive(all) }
            .create().showOverSandbox(activity)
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
        // Pressed before an idle moment came to make it: it is made now, and what it reads comes in as it would have.
        if (!answersReady) {
            answersReady = true
            readAhead()
        }
    }

    override fun review(card: BoardCard) {
        hold.release()?.let(::send)
        WebActivity.open(activity, WebActivity.onSandbox("/agents/${Uri.encode(card.id)}?view=changes", snapshot.open), card.title.orEmpty())
    }

    override fun carryOn(card: BoardCard) = carry(card, Request.Continue(RequestContinueInner(card.id)))

    override fun sendBooked(card: BoardCard) = carry(card, Request.SendBooked(RequestSendBookedInner(card.id)))

    /** The press leaves [card] at once, and is back on it with the reason if the sandbox refused. */
    private fun carry(card: BoardCard, request: Request) {
        carried[card.id] = card.updatedAt
        draw()
        Calls.send(request) { outcome ->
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
            say(activity.whyUnanswered(failed))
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
    // own to show (an offer, a hand-off), then the first few, which the sheet opens on. An inline question is on its card
    // whole, but for whether it may be answered with a secret, which any one read says.
    private fun readAhead() {
        if (!answersReady) return
        val cards = waiting()
        val wanted = cards.filter { it.ask == null }.take(READ_AHEAD) + cards.take(READ_AHEAD)
        val next = wanted.firstOrNull { reads.of(it) == null && (it.ask?.inline != true || reads.secrets == null) } ?: return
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
                val whole = standIn(card)
                val read = reads.of(card)
                when {
                    // Not changed for its read, were there one: what is being typed in it would be lost.
                    whole != null || read == null -> listOf(SheetItem(card, whole))
                    else -> read.filter { it.card.requestId != answered[card.id] }.map { SheetItem(card, it) }
                }
            }

        override val secrets: Boolean get() = reads.secrets == true

        override fun want(card: BoardCard) = reads.want(card)

        override fun answer(item: SheetItem, answer: CardAnswer, done: (failed: String?) -> Unit) {
            val request = item.ask?.card?.requestId ?: return
            answered[item.card.id] = request
            draw()
            BoardAsks.source.answer(answer) { failed ->
                if (failed == null) {
                    reads.answered(item.card.id, request)
                } else if (answered[item.card.id] == request) {
                    answered.remove(item.card.id)
                    draw()
                }
                done(failed?.let(activity::whyUnanswered))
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

    override fun more(lane: BoardLane) {
        pages = pages + (lane to (pages[lane] ?: 0) + 1)
        draw()
    }

    override fun fewer(lane: BoardLane) {
        pages = pages - lane
        draw()
    }

    override fun showElsewhere(sandbox: String?) =
        if (sandbox == null) sandboxes() else Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox)))

    override fun showUsage(provider: String) = UsageSheet(activity, ui).show(provider)

    override fun write(draft: DraftCard) = writeOn(draft)

    /** Off the board at once; Undo keeps the words again under the same agent, as if they had never gone. */
    override fun discard(draft: DraftCard) {
        val nothing = DraftWords("", emptyList())
        discarded = discarded + draft.agent
        draw()
        Calls.send(Request.KeepDraft(RequestKeepDraftInner(draft.agent, was = draft.words, words = nothing)))
        say(activity.getString(R.string.chat_drafts_discarded)) {
            discarded = discarded - draft.agent
            draw()
            Calls.send(Request.KeepDraft(RequestKeepDraftInner(draft.agent, was = nothing, words = draft.words)))
        }
    }

    // Clear files away every finished card of the lane that may go (`clearable`), folded or not, in one press with one Undo.
    override fun clearFinished() = archive(clearableIds(snapshot.board.orEmpty().filter { it.id !in hidden }, filter.copy(query = "")))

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
        main.removeCallbacks(lighting)
        back.remove()
        super.onDetachedFromWindow()
    }

    // Swipe left: Archive, or Restore in the archive (`cardSwipe.ts`), or Discard on a draft, with the receipt's Undo. Close is the web's for
    // a card no daemon registered, which the native board never draws.
    private inner class Swipe : ItemTouchHelper.SimpleCallback(0, ItemTouchHelper.LEFT) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val words = ui.paint(Ui.Type.ITEM, ui.color(R.color.fill_content)).apply { textAlign = Paint.Align.RIGHT }

        override fun onMove(view: RecyclerView, from: RecyclerView.ViewHolder, to: RecyclerView.ViewHolder) = false

        override fun getSwipeDirs(view: RecyclerView, holder: RecyclerView.ViewHolder): Int {
            if (cards.draftAt(holder.bindingAdapterPosition) != null) return ItemTouchHelper.LEFT
            val card = cards.cardAt(holder.bindingAdapterPosition)?.card ?: return 0
            return if (card.archived || card.canArchive) ItemTouchHelper.LEFT else 0
        }

        override fun onSwiped(holder: RecyclerView.ViewHolder, direction: Int) {
            cards.draftAt(holder.bindingAdapterPosition)?.let { return discard(it) }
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
            val draft = cards.draftAt(holder.bindingAdapterPosition)
            val item = holder.itemView
            if ((card != null || draft != null) && dx < 0) {
                paint.color = ui.color(if (draft != null) R.color.danger_fill else R.color.primary_fill)
                val radius = ui.px(Ui.CARD_RADIUS)
                canvas.drawRoundRect(item.right + dx, item.top.toFloat(), item.right.toFloat(), item.bottom.toFloat(), radius, radius, paint)
                words.color = ui.color(R.color.fill_content)
                val label = activity.getString(
                    when {
                        draft != null -> R.string.ui_action_discard
                        card?.archived == true -> R.string.ui_action_restore
                        else -> R.string.agents_agents_view_archive
                    },
                )
                canvas.drawText(label, item.right - ui.dp(20).toFloat(), item.top + item.height / 2f - (words.descent() + words.ascent()) / 2f, words)
            }
            super.onChildDraw(canvas, view, holder, dx, dy, state, active)
        }
    }

    // --- Redesign area 6: the card a new agent's first message put here -----------------------------------------------

    private var revealing: String? = null

    /** [agent]'s card brought into view, its lane's title over it, once the list holds it (now, or as it comes). */
    fun reveal(agent: String) {
        if (archiveOpen) closeArchive()
        if (filter.searching) header.closeSearch()
        revealing = agent
        revealOwed()
    }

    /** The drafts brought into view, the one just kept first of them, once the list holds one that was not there before. */
    fun revealDrafts() {
        if (archiveOpen) closeArchive()
        if (filter.searching) header.closeSearch()
        val before = snapshot.fresh.mapTo(HashSet()) { it.agent }
        draftsBefore = before
        revealOwed()
    }

    private var draftsBefore: Set<String>? = null

    private fun revealOwed() {
        val before = draftsBefore
        val agent = revealing
        val at = when {
            before != null -> cards.currentList.indexOfFirst { it is BoardRow.Draft && it.draft.agent !in before }
            agent != null -> cards.currentList.indexOfFirst { it is BoardRow.Card && it.card.id == agent }
            else -> return
        }
        if (at < 0) return
        revealing = null
        draftsBefore = null
        val scroller = object : androidx.recyclerview.widget.LinearSmoothScroller(activity) {
            override fun getVerticalSnapPreference(): Int = SNAP_TO_START
        }
        // The lane's title just above it, when it is the lane's first card.
        val headed = cards.currentList.getOrNull(at - 1).let { it is BoardRow.Lane || it is BoardRow.Drafts }
        scroller.targetPosition = if (headed) at - 1 else at
        list.layoutManager?.startSmoothScroll(scroller)
    }

    /** Where on the screen the drafts' title is or would be, for the sheet that keeps one to close into. */
    fun draftsTop(): Int? {
        val at = cards.currentList.indexOfFirst { it is BoardRow.Drafts || it is BoardRow.Lane && it.lane != BoardLane.Attention }
        val view = list.findViewHolderForAdapterPosition(at)?.itemView ?: list
        return IntArray(2).also(view::getLocationOnScreen)[1]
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
        /** Between the dock's top and a receipt over it. */
        const val RECEIPT_GAP = 12
        /** Between the last card and the dock, with the list at its end. */
        const val LAST_GAP = 12
        /** How far from the top a press on Agents jumps before it scrolls the rest. */
        const val NEAR_TOP = 12
        const val SEARCH_PAUSE = 150L
        /** Cards arrive, fold and slide for a moment before they stand where they will: the light waits that long. */
        const val LIGHT_SETTLE_MS = 600L
        /** How far over the middle of the board, of its height, an empty one's words stand on Sunset's picture. */
        const val SKY = 0.16f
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
