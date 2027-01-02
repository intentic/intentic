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
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardGroup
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
import dev.intentic.app.web.WebHost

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
) : LinearLayout(activity), MenuHost, LaneActs, PagedActs {
    private val ui = Ui(activity)
    private val cards = BoardAdapter(ui, this, this, this)
    private val menuOf = CardMenu(activity, this)
    private val main = Handler(Looper.getMainLooper())
    private var snapshot = Snapshot()

    // Whose cards each sandbox's board was last narrowed to.
    private val scopes = HashMap<String, String?>()

    // What narrows the board, and the cards its own presses moved before the core's word: filed away (hidden here at
    // once, back if the daemon refused), and the archive while its door is open.
    private var filter = BoardFilter()
    private var trays = TrayState()
    // How many pages of its folded cards each lane's foot has been pressed for.
    private var pages = emptyMap<BoardLane, Int>()
    // What the page said this sandbox's board holds beside its agents, and what of it the reader opened.
    private var told = PageBoard()
    private var lines = emptyMap<String, Int>()
    private var piles = emptySet<String>()
    private val folds = Folds(activity)
    private var stopTold: (() -> Unit)? = null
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
    // What the daemon has answered for whole: before it has, a filter that found nothing here has not found nothing.
    private var heard: Asked? = null
    private var asked = 0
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

    private val header = BoardHeader(ui, sandboxes, account, moonPressed, ::filtered)
    private val banner = LinkBanner(activity, ui, asksOnly = true, mends = { WebActivity.openSilent(activity, it) }).apply { padForBars(top = false, bottom = false) }
    private val emptyText = ui.body("").apply {
        gravity = Gravity.CENTER
        ui.onGround(this)
    }
    private val anyCase = ui.button(activity.getString(R.string.agents_agents_view_ignore_case), Ui.Tier.QUIET) { header.matchCase(false) }.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
        visibility = View.GONE
    }
    private val first = FirstAgent(ui) { words -> activity.startActivity(NewAgent.intent(activity, words)) }
    private val empty = ui.column(emptyText, anyCase, first).apply {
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
    val asks: Boolean get() = snapshot.open != null && !header.searching && !archiveOpen && !first.isShown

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
            lines = emptyMap()
            piles = emptySet()
            header.closeSearch()
            header.picked(next.open?.let(scopes::get))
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
        draw()
        banner.render(next)
        readAhead()
        if (answersReady) answers.refresh()
    }

    // Whose cards may be picked, while anyone but the reader can hold work here (the web's `sharedAccess`): a sandbox shared
    // with them, or one where somebody else owns a card. The page names the others; one it has not said yet goes by address.
    private fun people(): List<PageOwner> {
        val me = email() ?: return emptyList()
        val role = snapshot.openSandbox?.role
        val named = told.owners.filterNot { it.email.equals(me, ignoreCase = true) }
        val known = (named.map { it.email } + me).mapTo(HashSet(), String::lowercase)
        val others = named + snapshot.board.orEmpty().mapNotNull { it.owner }.distinctBy(String::lowercase)
            .filter { it.lowercase() !in known }.sorted().map { PageOwner(it, it.substringBefore('@')) }
        if (others.isEmpty() && (role == null || role == "owner")) return emptyList()
        return listOf(PageOwner(me, activity.getString(R.string.agents_agents_view_mine))) + others
    }

    private fun email(): String? = (snapshot.session as? SessionState.SignedIn)?.content?.email

    private fun draw() {
        told = snapshot.open?.let(PageBoards::of) ?: PageBoard()
        header.shared(people())
        val role = snapshot.openSandbox?.role
        val drives = SandboxSheet.drives(role)
        val answersHere = SandboxSheet.atLeast(role, "collaborator")
        // An agent the page's card stands for (a list's, a run's step) is read there, and has none of its own.
        val board = snapshot.board?.filter { it.id !in hidden && it.id !in told.stands }
        val beside = if (archiveOpen) emptyList() else told.cards
        val drafts = if (archiveOpen) emptyList() else snapshot.fresh.filter { it.agent !in discarded }
        val unsent = snapshot.unsent.associate { it.agent to it.said() }
        val said = snapshot.words
        header.words(said)
        val paged = Beside(beside, told.faces, lines, piles) { card, row -> snapshot.open?.let { PageBoards.waits(it, card, row) } == true }
        val rows = if (archiveOpen) {
            archiveRows(archive.orEmpty(), filter, trays, purges = canShip)
        } else {
            boardRows(board.orEmpty(), filter, trays, filedAway(), elsewhere, drafts, usage, pages, unsent, paged, folds.shut, folds.drafts).map { row ->
                if (row is BoardRow.Lane && !drives) return@map row.copy(clearable = 0)
                if (row !is BoardRow.Card) return@map row
                val settled = answered[row.card.id]
                val form = askForm(row.card, settled, reads.words(row.card), ::fits)
                row.copy(
                    // Who may only look reads what is asked where it is asked.
                    ask = if (answersHere || form == null || form is AskForm.Report) form else AskForm.Other(reads.words(row.card)),
                    // Nor may they carry a turn on.
                    settled = settled != null || row.card.id in carried || !drives,
                    unsent = unsent[row.card.id],
                )
            } + archiveHits(archive.orEmpty(), filter, trays) + earlierRows(earlier(), filter, paged)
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
        header.searchable(snapshot.open != null && (board.orEmpty().isNotEmpty() || beside.isNotEmpty() || drafts.isNotEmpty() || archiveOpen || header.searching))
        backOn()
        val found = if (filter.searching) matchCount(if (archiveOpen) shown else shown + archive.orEmpty(), filter, drafts, paged, unsent) else 0
        val asking = filter.searching && heard != wanted()
        header.matches(found.takeIf { filter.searching && !(asking && it == 0) })
        // What waits in other sandboxes is not this one's work: without a card of its own the board still says so.
        // (2026-12-25) One line of theirs left it saying only "Finished", over an empty screen.
        val drawn = rows.any { it is BoardRow.Card || it is BoardRow.Drafts || it is BoardRow.Paged }
        val words = if (drawn) null else emptyWords(asking)
        // Nothing here yet, and nothing filed away: the first agent's place, with the ways to start it (`FirstAgentSlot.vue`).
        val starts = words != null && !filter.searching && !archiveOpen && drives && snapshot.board?.isEmpty() == true && archive?.isEmpty() == true
        first.show(if (starts) told.starters else emptyList())
        empty.visibility = if (words == null) View.GONE else View.VISIBLE
        emptyText.text = words.orEmpty()
        emptyText.visibility = if (first.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        anyCase.visibility = if (words != null && filter.searching && filter.matchCase) View.VISIBLE else View.GONE
        asksChanged()
        scheduleTick()
    }

    // What stands in for the cards where there are none; null where nothing is owed: an empty archive's heading says all
    // there is, and a sandbox that opens as fast as most do has its cards up before a word would be read.
    private fun emptyWords(asking: Boolean): String? = when {
        snapshot.open == null -> activity.getString(R.string.sandbox_use_sandbox_liveness_no_sandbox_selected)
        snapshot.board == null -> linkWord?.takeIf { linkSaid }?.say(activity, snapshot.openSandbox?.name.orEmpty())
        filter.searching -> when {
            asking -> null
            filter.matchCase -> activity.getString(R.string.agents_agents_view_no_agent_mentions) + filter.term + activity.getString(R.string.agents_agents_view_those_exact_capitals)
            else -> activity.getString(R.string.agents_agents_view_no_agent_yours_mentions, filter.term)
        }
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

    // What the daemon is asked: the words, and whether their capitals count.
    private data class Asked(val term: String, val matchCase: Boolean)

    private fun wanted() = Asked(filter.term, filter.matchCase)

    private fun filtered(query: String, owner: String?, matchCase: Boolean) {
        val before = wanted()
        snapshot.open?.let { scopes[it] = owner }
        if (filter.owner != owner) toStart = true
        filter = filter.copy(query = query, owner = owner, matchCase = matchCase)
        if (before != wanted()) {
            filter = filter.copy(hits = emptyMap())
            heard = null
            asked = 0
            toStart = true
            main.removeCallbacks(search)
            if (filter.searching) main.postDelayed(search, SEARCH_PAUSE)
        }
        draw()
    }

    // The daemon's tier of the filter: what either side said in the chats, the archive's too (`useAgentFilter.ts`), and with
    // it the page's, the earlier chats no card stands for. A sandbox still reading its chats in, or one that did not answer,
    // has not said there is nothing: it is asked again, less often each time, while its words are the ones looked for.
    private fun searchDaemon() {
        val asked = wanted()
        if (!filter.searching) return
        if (this.asked == 0) WebHost.search(asked.term, asked.matchCase)
        this.asked += 1
        Calls.send(Request.SearchAgents(RequestSearchAgentsInner(query = asked.term, matchCase = asked.matchCase))) { outcome ->
            if (wanted() != asked) return@send
            val hits = (outcome as? Outcome.AgentHits)?.content
            if (hits != null) filter = filter.copy(hits = hits.hits.associateBy { it.id })
            if (hits != null && !hits.indexing) {
                heard = asked
            } else {
                main.removeCallbacks(search)
                main.postDelayed(search, SEARCH_AGAIN * this.asked.coerceAtMost(SEARCH_SLOWEST))
            }
            draw()
        }
    }

    // The earlier chats the page found for the words looked for now.
    private fun earlier(): PageCard? = PageBoards.earlier?.takeIf { it.sandbox == snapshot.open && it.query == filter.term }?.card

    private fun loadArchive(read: (List<BoardCard>) -> Unit = {}) {
        val sandbox = snapshot.open ?: return
        archiveOf = sandbox
        Calls.send(Request.ArchivedAgents) { outcome ->
            if (outcome is Outcome.Cards && snapshot.open == sandbox) {
                archive = outcome.content.cards
                draw()
                read(outcome.content.cards)
            }
        }
    }

    // --- The card's presses (CardActs, MenuHost) ---------------------------------------------------------------------

    override val canShip: Boolean get() = SandboxSheet.atLeast(snapshot.openSandbox?.role, "maintainer")

    override fun open(card: BoardCard) {
        // The conversation reads the card's asks itself: an answer still held goes first.
        hold.release()?.let(::send)
        // One the app's own conversation cannot show (somebody's private one) opens on the page's.
        val page = told.faces[card.id]?.path
        if (page == null) openCard(card) else WebActivity.open(activity, WebActivity.onSandbox(page, snapshot.open), named(card))
    }

    // What a card goes by, as it draws it: the name the page gives it, else its title.
    private fun named(card: BoardCard): String =
        told.faces[card.id]?.title ?: card.title?.takeIf(String::isNotBlank) ?: activity.getString(snapshot.words.untitledAgent)

    // How many cards the archive holds, each with what was filed under it as one.
    private fun filedAway(): Int? = archive?.let { filed -> archiveRows(filed).count { it is BoardRow.Card } }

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
        val cancels = snapshot.board.orEmpty().filter { it.id in ids }.sumOf { it.cancels?.toInt() ?: 0 }
        hidden = hidden + ids
        draw()
        Calls.send(Request.Archive(RequestArchiveInner(agents = ids))) { outcome ->
            // What went is off the board by now, and what the sandbox would not let go is back on it.
            hidden = hidden - ids.toSet()
            draw()
            if (outcome is Outcome.Failed) {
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
            val filed = activity.resources.getQuantityString(R.plurals.agents_use_agents_archive_archived_count, ids.size, ids.size)
            // Bringing them back does not book again what filing them away cancelled.
            val lost = if (cancels == 0) null else activity.resources.getQuantityString(R.plurals.agents_agent_card_archive_cancels_scheduled, cancels, cancels)
            say(listOfNotNull(filed, lost).joinToString(" ")) { restore(ids) }
        }
    }

    override fun archiveCard(card: BoardCard, cancelled: () -> Unit) {
        val riders = familyOf(card, snapshot.board.orEmpty())
        if (riders.isEmpty()) {
            archive(listOf(card.id))
            return
        }
        val title = named(card)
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
        val filed = archive.orEmpty()
        val family = (ids + filed.filter { it.id in ids }.flatMap { familyOf(it, filed) }).distinct()
        archive = filed.filter { it.id !in family }
        draw()
        Calls.send(Request.Restore(RequestRestoreInner(agents = family))) { outcome ->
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

    /** What goes is said before it does, and whose else it is: this is everybody's archive, and there is no bringing it back. */
    override fun purgeArchive() {
        val filed = archive.orEmpty()
        val me = email()
        val others = filed.filter { it.owner != null && !it.owner.equals(me, ignoreCase = true) }
        val names = others.mapNotNull { it.owner }.distinctBy(String::lowercase).map { email ->
            told.owners.firstOrNull { it.email.equals(email, ignoreCase = true) }?.label ?: email.substringBefore('@')
        }.sorted()
        fun counted(plural: Int, count: Int, vararg more: String) = activity.resources.getQuantityString(plural, count, count.toString(), *more)
        val words = listOfNotNull(
            counted(R.plurals.agents_agents_view_archived_will_be_deleted, filed.size),
            others.size.takeIf { it > 0 }?.let { counted(R.plurals.agents_agents_view_archived_others, it, names.joinToString(", ")) },
            activity.getString(R.string.agents_agents_view_work_they_already_landed),
        )
        android.app.AlertDialog.Builder(activity)
            .setTitle(R.string.agents_agents_view_delete_every_archived_agent)
            .setMessage(words.joinToString("\n\n"))
            .setNegativeButton(R.string.ui_action_cancel, null)
            .setPositiveButton(counted(R.plurals.agents_agents_view_delete_agents, filed.size)) { _, _ ->
                Calls.send(Request.PurgeArchive) { outcome ->
                    if (outcome is Outcome.Failed) {
                        say(outcome.content.message.ifBlank { activity.getString(R.string.agents_use_agents_archive_couldnt_delete_archive) })
                        return@send
                    }
                    loadArchive { left -> say(counted(R.plurals.agents_use_agents_archive_deleted_count, filed.size - left.count { it in filed })) }
                }
            }
            .create().showOverSandbox(activity)
    }

    override fun foldDrafts() {
        folds.toggleDrafts()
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

    // --- The page's cards (PagedActs) --------------------------------------------------------------------------------

    override fun openPaged(card: PageCard, row: PageRow?) {
        val path = row?.path ?: card.path ?: return
        WebActivity.open(activity, WebActivity.onSandbox(path, snapshot.open), row?.title ?: card.title)
    }

    override fun pressPaged(card: PageCard, press: PagePress, row: PageRow?) = pressPage(card.id, card.title, press, row) { openPaged(card, row) }

    override fun openFace(face: PageFace, row: PageRow) {
        row.path?.let { WebActivity.open(activity, WebActivity.onSandbox(it, snapshot.open), row.title) }
    }

    override fun pressFace(face: PageFace, press: PagePress, row: PageRow?) {
        val card = shown.firstOrNull { it.id == face.agent } ?: return
        pressPage(face.card, named(card), press, row) { open(card) }
    }

    // One of the page's presses, on [card] or on [row] of it: to where it leads, once asked where it asks, or done by the page.
    private fun pressPage(card: String, name: String, press: PagePress, row: PageRow?, opens: () -> Unit) {
        press.path?.let { return WebActivity.open(activity, WebActivity.onSandbox(it, snapshot.open), name) }
        if (press.opens) return opens()
        val sandbox = snapshot.open ?: return
        val asks = press.asks ?: return pressNow(sandbox, card, press, row)
        android.app.AlertDialog.Builder(activity)
            .setTitle(asks.title)
            .setMessage(asks.words)
            .setNegativeButton(R.string.ui_action_cancel, null)
            .setPositiveButton(press.label) { _, _ -> pressNow(sandbox, card, press, row) }
            .create().showOverSandbox(activity)
    }

    private fun pressNow(sandbox: String, card: String, press: PagePress, row: PageRow?) {
        PageBoards.press(sandbox, card, press.id, row?.id)
        // The page may be a while in coming, or not come: the press is given back, and says it did not go.
        main.postDelayed({
            if (PageBoards.waits(sandbox, card, row?.id)) {
                PageBoards.lost()
                say(activity.getString(R.string.agents_asks_press_failed))
            }
        }, PRESS_PATIENCE)
    }

    override fun morePaged(row: BoardRow.Paged) {
        if (row.folded == 0) return openPaged(row.card)
        lines = lines + (row.card.id to (lines[row.card.id] ?: 0) + 1)
        draw()
    }

    override fun fewerPaged(card: PageCard) {
        lines = lines - card.id
        draw()
    }

    override fun pile(pile: String) {
        piles = if (pile in piles) piles - pile else piles + pile
        draw()
    }

    override fun fold(group: CardGroup) {
        folds.toggle(group)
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
    // left an age up to a minute behind the web's): a running turn's elapsed time at its next second in its first
    // minute, then as an age does, at its next minute, hour or day.
    private fun scheduleTick() {
        main.removeCallbacks(ticking)
        if (!isAttachedToWindow || windowVisibility != VISIBLE || !isShown) return
        // allow(product-polling): the cards say how long each agent has run or rested, a display of elapsed time; ticks only while the board is on screen, at the moment a clock changes
        main.postDelayed(ticking, nextTick(shown, System.currentTimeMillis()))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        (activity as? ComponentActivity)?.onBackPressedDispatcher?.addCallback(back)
        stopTold = PageBoards.observe { if (drawnOnce) draw() }
        if (drawnOnce && snapshot.open?.let(PageBoards::of) != told) draw()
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
        if (isVisible && isAttachedToWindow && windowVisibility == VISIBLE) {
            tick()
            WebHost.tellCards()
        }
        backOn()
    }

    private fun backOn() {
        back.isEnabled = isShown && (archiveOpen || header.searching)
    }

    override fun onDetachedFromWindow() {
        hold.release()?.let(::send)
        stopTold?.invoke()
        stopTold = null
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
        if (folds.drafts) foldDrafts()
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
        /** How long before a search the sandbox could not finish is asked again, and by how many of those at most. */
        const val SEARCH_AGAIN = 1_500L
        const val SEARCH_SLOWEST = 6
        /** Cards arrive, fold and slide for a moment before they stand where they will: the light waits that long. */
        const val LIGHT_SETTLE_MS = 600L
        /** How far over the middle of the board, of its height, an empty one's words stand on Sunset's picture. */
        const val SKY = 0.16f
        const val RECEIPT = 4_000L
        const val RECEIPT_WITH_UNDO = 8_000L
        /** How long a card's answer waits, its Undo along the foot, before it goes. */
        const val ANSWER_UNDO = 5_000L
        /** How long a press on one of the page's cards waits for the page: past a slow phone's load of it. */
        const val PRESS_PATIENCE = 30_000L
        /** How many waiting cards' asks are read ahead of the sheet. */
        const val READ_AHEAD = 4
    }
}

/** How long until the first of [cards]' clocks changes, each at its next unit: seconds only in a running turn's first minute. */
fun nextTick(cards: List<BoardCard>, now: Long): Long {
    val second = 1_000L
    val minute = 60_000L
    val hour = 60 * minute
    val day = 24 * hour
    var soonest = minute
    for (card in cards) {
        val started = card.startedAt
        val running = card.working && started != null
        val age = now - (if (running) started else card.archivedAt ?: card.answeredAt).toLong()
        val unit = when {
            running && age < minute -> second
            age < hour -> minute
            age < day -> hour
            running || age < 7 * day -> day
            else -> continue
        }
        soonest = minOf(soonest, unit - Math.floorMod(age, unit))
    }
    // A hair past the boundary, so the clock reads the new value rather than the old one a millisecond early.
    return soonest + 20
}
