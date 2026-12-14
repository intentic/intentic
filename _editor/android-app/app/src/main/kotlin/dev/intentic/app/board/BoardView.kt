package dev.intentic.app.board

import android.app.Activity
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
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
import dev.intentic.app.auth.Passkeys
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestArchiveInner
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.RequestReactInner
import dev.intentic.app.core.RequestRestoreInner
import dev.intentic.app.core.RequestSearchAgentsInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars

/**
 * The signed-in home: the open sandbox's name (which opens the switcher) and the menu, the link's banner when it is
 * not simply live, the header's Everyone / Mine and filter, and the board's lanes; or, behind the Finished lane's door,
 * the archive in their place. A card's long press is its menu, and a swipe left files it away (or brings it back) with
 * an Undo along the foot. Pulling down asks the platform for the sandboxes again.
 */
class BoardView(private val activity: Activity, private val openCard: (BoardCard) -> Unit, newAgent: () -> Unit) : LinearLayout(activity), MenuHost, LaneActs {
    private val ui = Ui(activity)
    private val ages = AgeText(activity)
    private val cards = BoardAdapter(ui, this, this)
    private val menuOf = CardMenu(activity, this)
    private val sheet = SandboxSheet(activity, ::switchTo)
    private val menuSheet = MenuSheet(activity, ::switchTo, ::signOut)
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

    private val name = ui.text("", 18f, 600, R.color.content).apply {
        setCompoundDrawablesRelativeWithIntrinsicBounds(null, null, ui.icon(R.drawable.ic_expand, R.color.muted), null)
        compoundDrawablePadding = ui.dp(4)
        minHeight = ui.dp(48)
        gravity = Gravity.CENTER_VERTICAL
        setOnClickListener { sheet.show(snapshot.sandboxes, snapshot.open) }
        background = ui.ripple()
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        // Short of the menu's room, which a long name measured first would otherwise take.
        maxWidth = activity.resources.displayMetrics.widthPixels - ui.dp(96)
    }
    private val menu = ui.iconButton(R.drawable.ic_more, activity.getString(R.string.shared_menu)) { showMenu() }
    private val header = BoardHeader(ui) { query, matchCase, mine -> filtered(query, matchCase, mine) }
    private val banner = ui.text("", 14f, 500, R.color.content).apply {
        setPadding(ui.dp(20), ui.dp(8), ui.dp(20), ui.dp(8))
        visibility = View.GONE
    }
    private val emptyText = ui.body("", muted = true).apply { gravity = Gravity.CENTER }
    private val ignoreCase = ui.button(activity.getString(R.string.agents_agents_view_ignore_case), Ui.Tone.QUIET) { header.setMatchCase(false) }
    private val trimSpaces = ui.button(activity.getString(R.string.agents_agents_view_ignore_outer_spaces), Ui.Tone.QUIET) { header.query = header.query.trim() }
    private val empty = ui.column(emptyText, ignoreCase, trimSpaces).apply {
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(ui.dp(32), ui.dp(32), ui.dp(32), ui.dp(32))
    }
    private val list = RecyclerView(activity).apply {
        layoutManager = LinearLayoutManager(activity)
        adapter = cards
        clipToPadding = false
        setPadding(0, ui.dp(4), 0, ui.dp(88))
        // The tick rebinds rows in place; the default animator would cross-fade every card once a second.
        itemAnimator = null
    }
    private val refresh = SwipeRefreshLayout(activity).apply {
        addView(list)
        setColorSchemeColors(ui.color(R.color.accent))
        setProgressBackgroundColorSchemeColor(ui.color(R.color.overlay))
        setOnRefreshListener {
            Calls.send(Request.RefreshSandboxes) { isRefreshing = false }
        }
    }
    // The web phone board's floating "New agent", over the list's bottom end.
    private val start = ui.button(activity.getString(R.string.chat_words_new_agent)) { newAgent() }.apply {
        setCompoundDrawablesRelativeWithIntrinsicBounds(ui.icon(R.drawable.ic_add, R.color.fill_content), null, null, null)
        compoundDrawablePadding = ui.dp(6)
        background = android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(ui.color(R.color.primary_tint)),
            ui.surface(R.color.primary_fill, radius = 28),
            null,
        )
        elevation = ui.dp(4).toFloat()
        setPadding(ui.dp(18), ui.dp(12), ui.dp(22), ui.dp(12))
    }
    // A receipt along the foot (the web's notification lane): what a press did, with its Undo.
    private val receiptText = ui.text("", 14f, 500, R.color.content).apply {
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val receiptUndo = ui.button(activity.getString(R.string.ui_action_undo), Ui.Tone.QUIET) {}.apply {
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }
    private val receipt = ui.row(receiptText, receiptUndo).apply {
        background = ui.surface(R.color.overlay, radius = 12, stroke = R.color.line)
        elevation = ui.dp(6).toFloat()
        setPadding(ui.dp(16), ui.dp(4), ui.dp(4), ui.dp(4))
        minimumHeight = ui.dp(52)
        visibility = View.GONE
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val hideReceipt = Runnable { receipt.visibility = View.GONE }
    private val search = Runnable { searchDaemon() }
    private val ticking = Runnable { tick() }
    // Back shuts the archive, then clears the filter, before it leaves the board.
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (archiveOpen) closeArchive() else header.query = ""
        }
    }

    init {
        orientation = VERTICAL
        // The name only as wide as itself, so its chevron sits beside it; the space after it pushes the menu to the end.
        val bar = ui.row(name, View(activity).apply { layoutParams = LayoutParams(0, 0, 1f) }, menu).apply {
            setPadding(ui.dp(20), ui.dp(4), ui.dp(8), ui.dp(4))
        }
        name.layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, 0f)
        bar.padForBars(bottom = false)
        list.padForBars(top = false)
        addView(bar)
        addView(banner)
        addView(header)
        val above = FrameLayout(activity).apply {
            addView(receipt, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM).apply {
                setMargins(ui.dp(12), ui.dp(12), ui.dp(12), ui.dp(84))
            })
            addView(start, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply {
                setMargins(ui.dp(16), ui.dp(16), ui.dp(16), ui.dp(16))
            })
            padForBars(top = false)
            // The layer itself takes no touch: only its receipt and button do.
            isClickable = false
        }
        addView(FrameLayout(activity).apply {
            addView(refresh)
            addView(empty, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            addView(above)
        }, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
        ItemTouchHelper(Swipe()).attachToRecyclerView(list)
    }

    fun render(next: Snapshot) {
        val sandboxChanged = next.open != snapshot.open
        snapshot = next
        if (sandboxChanged) {
            archiveOpen = false
            hidden = emptySet()
            trays = TrayState()
        }
        name.text = next.openSandbox?.name ?: activity.getString(R.string.sandbox_sandbox_switcher_sandboxes)
        val ids = next.board.orEmpty().mapTo(HashSet()) { it.id }
        // Something left the board (filed away here or on another screen): the archive's count moved with it.
        val left = boardIds.any { it !in ids }
        boardIds = ids
        hidden = hidden.filterTo(HashSet()) { it in ids }
        if (next.open != null && (next.open != archiveOf || left)) loadArchive()
        header.shared(shared(next))
        draw()
        showBanner(bannerOf(next.link, next.openSandbox?.name, activity, ages))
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
            boardRows(board.orEmpty(), filter, trays, archive?.size)
        }
        shown = if (archiveOpen) archive.orEmpty() else board.orEmpty()
        cards.submitList(rows)
        header.visibility = if (snapshot.open != null && (board.orEmpty().isNotEmpty() || archiveOpen || filter.query.isNotEmpty())) View.VISIBLE else View.GONE
        header.matches(if (filter.searching) matchCount(shown, filter) else null)
        back.isEnabled = archiveOpen || filter.query.isNotEmpty()
        val cardsShown = rows.any { it is BoardRow.Card }
        // Nothing to say before the core has said this sandbox's board, kept or fresh; an empty archive's heading says
        // all there is.
        val loading = snapshot.open != null && snapshot.board == null
        empty.visibility = if (cardsShown || loading || (archiveOpen && !filter.searching)) View.GONE else View.VISIBLE
        val asked = filter.term
        ignoreCase.visibility = View.GONE
        trimSpaces.visibility = View.GONE
        emptyText.text = when {
            snapshot.open == null -> activity.getString(R.string.sandbox_use_sandbox_liveness_no_sandbox_selected)
            filter.searching && filter.matchCase -> {
                ignoreCase.visibility = View.VISIBLE
                "${activity.getString(R.string.agents_agents_view_no_agent_mentions)}$asked${activity.getString(R.string.agents_agents_view_those_exact_capitals)}"
            }
            filter.searching -> activity.getString(R.string.agents_agents_view_no_agent_yours_mentions, asked)
            else -> activity.getString(R.string.agents_agents_view_no_agents_working_start)
        }
        if (filter.searching && asked != asked.trim()) trimSpaces.visibility = View.VISIBLE
        scheduleTick()
    }

    private fun filtered(query: String, matchCase: Boolean, mine: Boolean) {
        val before = filter
        filter = filter.copy(query = query, matchCase = matchCase, mine = if (mine) email() else null)
        if (before.term != filter.term || before.matchCase != filter.matchCase) {
            filter = filter.copy(hits = emptyMap())
            main.removeCallbacks(search)
            if (filter.searching) main.postDelayed(search, SEARCH_PAUSE)
        }
        draw()
    }

    // The daemon's tier of the filter: what either side said in the chats, the archive's too (`useAgentFilter.ts`).
    private fun searchDaemon() {
        val asked = filter
        if (!asked.searching) return
        Calls.send(Request.SearchAgents(RequestSearchAgentsInner(query = asked.term, matchCase = asked.matchCase))) { outcome ->
            if (outcome is Outcome.AgentHits && filter.term == asked.term && filter.matchCase == asked.matchCase) {
                filter = filter.copy(hits = outcome.content.hits.associate { it.id to it.snippet })
                draw()
            }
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

    override fun open(card: BoardCard) = openCard(card)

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
        main.removeCallbacks(hideReceipt)
        receiptText.text = text
        receiptUndo.visibility = if (undo == null) View.GONE else View.VISIBLE
        receiptUndo.setOnClickListener {
            receipt.visibility = View.GONE
            undo?.invoke()
        }
        receipt.visibility = View.VISIBLE
        main.postDelayed(hideReceipt, if (undo == null) RECEIPT else RECEIPT_WITH_UNDO)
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

    // Clear files away every finished card the lane shows that may go (`clearable`), in one press with one Undo.
    override fun clearFinished() {
        val ids = boardRows(snapshot.board.orEmpty().filter { it.id !in hidden }, filter.copy(query = ""), trays)
            .filterIsInstance<BoardRow.Card>()
            .filter { it.card.lane == BoardLane.Finished && it.card.clearable }
            .map { it.card.id }
        archive(ids)
    }

    // --- The bar ---------------------------------------------------------------------------------------------------

    private fun switchTo(sandbox: SandboxRow) = Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = sandbox.id)))

    private fun showMenu() = menuSheet.show(email(), snapshot.sandboxes, snapshot.openSandbox)

    private fun showBanner(shown: Banner?) {
        banner.visibility = if (shown == null) View.GONE else View.VISIBLE
        if (shown == null) return
        banner.text = shown.text
        banner.setTextColor(ui.color(if (shown.trouble) R.color.warning else R.color.muted))
        banner.setBackgroundColor(ui.color(if (shown.trouble) R.color.warning_tint else R.color.overlay))
        // A banner that is a button is a whole finger's height; one that only says something is no button at all
        // (setOnClickListener makes a view clickable even when handed null).
        val action: (() -> Unit)? = when {
            shown.signInAgain -> ::signOut
            shown.passkey != null -> { -> passkey(shown.passkey) }
            else -> null
        }
        banner.setOnClickListener(action?.let { run -> View.OnClickListener { run() } })
        banner.isClickable = action != null
        banner.minHeight = if (action != null) ui.dp(48) else 0
    }

    private fun signOut() = Calls.send(Request.SignOut)

    // The core reconnects by itself once the ceremony went through; a closed sheet leaves the banner as it was.
    private var ceremony = false

    private fun passkey(asked: Passkey) {
        val sandbox = snapshot.open ?: return
        if (ceremony) {
            return
        }
        ceremony = true
        Passkeys(activity).run(sandbox, asked.register) { failed ->
            ceremony = false
            if (failed != null) {
                val sentence = activity.getString(if (asked.register) R.string.sandbox_sign_in_wall_passkey_not_added else R.string.sandbox_sign_in_wall_passkey_sign_in_incomplete)
                android.widget.Toast.makeText(activity, "$sentence $failed".trim(), android.widget.Toast.LENGTH_LONG).show()
            }
        }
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
        if (!isAttachedToWindow || windowVisibility != VISIBLE) return
        // allow(product-polling): the cards say how long each agent has run or rested, a display of elapsed time; ticks only while the board is on screen, at the moment a clock changes
        main.postDelayed(ticking, nextTick(shown, System.currentTimeMillis()))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        (activity as? ComponentActivity)?.onBackPressedDispatcher?.addCallback(back)
        scheduleTick()
    }

    // The app in the background, or another screen over the board: its clocks stop, and are put right at once when it
    // is back, rather than ticking for nobody.
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        main.removeCallbacks(ticking)
        if (visibility == VISIBLE && isAttachedToWindow) tick()
    }

    override fun onDetachedFromWindow() {
        main.removeCallbacks(ticking)
        main.removeCallbacks(search)
        main.removeCallbacks(hideReceipt)
        back.remove()
        super.onDetachedFromWindow()
    }

    // Swipe left: Archive, or Restore in the archive (`cardSwipe.ts`), with the receipt's Undo. Close is the web's for
    // a card no daemon registered, which the native board never draws.
    private inner class Swipe : ItemTouchHelper.SimpleCallback(0, ItemTouchHelper.LEFT) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val words = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = android.util.TypedValue.applyDimension(android.util.TypedValue.COMPLEX_UNIT_SP, 15f, resources.displayMetrics)
            typeface = ui.face(R.font.public_sans, 600)
            textAlign = Paint.Align.RIGHT
        }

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
                val radius = ui.dp(14).toFloat()
                canvas.drawRoundRect(item.right + dx, item.top.toFloat(), item.right.toFloat(), item.bottom.toFloat(), radius, radius, paint)
                words.color = ui.color(R.color.fill_content)
                val label = activity.getString(if (card.archived) R.string.ui_action_restore else R.string.agents_agents_view_archive)
                canvas.drawText(label, item.right - ui.dp(20).toFloat(), item.top + item.height / 2f - (words.descent() + words.ascent()) / 2f, words)
            }
            super.onChildDraw(canvas, view, holder, dx, dy, state, active)
        }
    }

    private companion object {
        const val SEARCH_PAUSE = 150L
        const val RECEIPT = 4_000L
        const val RECEIPT_WITH_UNDO = 8_000L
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
