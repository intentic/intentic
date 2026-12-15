package dev.intentic.app.conversation

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.browser.customtabs.CustomTabsIntent
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.board.bannerOf
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Core
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Event
import dev.intentic.app.core.ForkFiles
import dev.intentic.app.core.ForkOf
import dev.intentic.app.core.MessageActions
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeSessionDefaultsInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestAnswerInner
import dev.intentic.app.core.RequestAsksInner
import dev.intentic.app.core.RequestCloseConversationInner
import dev.intentic.app.core.RequestContinueInner
import dev.intentic.app.core.RequestLandInner
import dev.intentic.app.core.RequestMessageActionsInner
import dev.intentic.app.core.RequestOlderRowsInner
import dev.intentic.app.core.RequestOpenConversationInner
import dev.intentic.app.core.RequestRestoreInner
import dev.intentic.app.core.RequestRewindInner
import dev.intentic.app.core.RequestSendInner
import dev.intentic.app.core.RequestSessionFactsInner
import dev.intentic.app.core.RequestSteerInner
import dev.intentic.app.core.RequestStopInner
import dev.intentic.app.core.RequestStopJobInner
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.newagent.Shortcuts
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.fitKeyboard
import dev.intentic.app.ui.padForBars
import dev.intentic.app.web.WebActivity

/**
 * One agent's conversation, laid out as the approved mock's: its bar ([ChatHeader]) over its rows ([TranscriptList]),
 * moving away while they are read with the turn's prompt pinned under it and "↓ 3 new" over the dock ([Reading]); the
 * one-line strips and the deck of everything waiting on the person over the composer ([AskDock]); and the composer.
 * It opens only for an agent that exists: a new one is the New agent sheet over the board (redesign area 6), a fork's
 * first message too.
 */
open class ConversationActivity : ComponentActivity(), DockHost, MessageHost {
    protected var agent: String? = null
    private lateinit var ui: Ui
    private lateinit var transcript: TranscriptList
    private lateinit var composer: Composer
    private lateinit var header: ChatHeader
    private lateinit var dock: AskDock
    private lateinit var reading: Reading
    private lateinit var loading: TextView
    private lateinit var speech: Speech
    private lateinit var messages: MessageMenu
    private var madeIn = 0
    @Volatile private var listening: AutoCloseable? = null
    @Volatile private var early: AutoCloseable? = null
    private var watching: AutoCloseable? = null
    private val main = Handler(Looper.getMainLooper())

    private var facts: SessionFacts? = null
    private var defaults: OutcomeSessionDefaultsInner? = null
    private var editing: Editing? = null
    private var rowsCame = false
    private var shortcutTitle: String? = null
    private var factsAsking = false
    private var factsAgain = false
    private var asksAsking = false
    private var asksAgain = false
    private var asksAt = 0L
    private var waiting: List<AskCard> = emptyList()

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        Looks.apply(this, base.resources.configuration)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        madeIn = Looks.generation
        agent = savedInstanceState?.getString(AGENT) ?: intent.getStringExtra(EXTRA_AGENT)
        if (agent == null) {
            // No empty conversation screen: a new agent is the sheet over the board, with any words offered for it.
            startActivity(NewAgent.intent(this, intent.getStringExtra(EXTRA_COMPOSE)))
            finish()
            return
        }
        ui = Ui(this)
        speech = Speech(applicationContext)
        messages = MessageMenu(this, this, speech)
        transcript = TranscriptList(this, ui, RowLook(this), this, agent, ::older, ::rowsDrawn)
        composer = Composer(this, ui, ::send, ::stop).apply {
            agent(this@ConversationActivity.agent)
            savedInstanceState?.getString(DRAFT)?.let { draft = it }
            // Words a page offered for this conversation: added to the draft, never sent by themselves.
            if (savedInstanceState == null) intent.getStringExtra(EXTRA_COMPOSE)?.let { offered -> draft = listOf(draft, offered).filter(String::isNotBlank).joinToString("\n") }
            padForBars(top = false)
        }
        header = ChatHeader(ui, ::finish, ::showChats, ::review, ::showSession)
        dock = AskDock(ui, this)
        loading = ui.text(getString(R.string.ui_status_loading), Ui.Type.BODY, R.color.muted).apply {
            gravity = Gravity.CENTER
            setPadding(ui.dp(24), ui.dp(24), ui.dp(24), ui.dp(24))
            visibility = if (agent == null) View.GONE else View.VISIBLE
        }
        // The rows fill the frame, under the bar that lies over them (Reading pads them once for it).
        val body = FrameLayout(this).apply {
            addView(transcript.view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            addView(loading, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        reading = Reading(ui, transcript, header).apply { lay(body) }
        ui.ground(this)
        setContentView(FrameLayout(this).apply {
            fitKeyboard()
            addView(ui.column(body, dock, composer), FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        })
        val ages = AgeText(this)
        var board: Any? = null
        watching = AppState.watch { snapshot ->
            // Opened offline or before the link is up: says so where the rows will be, never a blank screen.
            if (!rowsCame) {
                loading.text = bannerOf(snapshot.link, snapshot.openSandbox?.name, this, ages)?.text ?: getString(R.string.ui_status_loading)
            }
            if (snapshot.board !== board) {
                board = snapshot.board
                askFacts()
            }
            render()
        }
        // The conversation is asked for the moment the core is up, from the thread that started it on a cold start, so
        // its rows are on their way while this screen draws its first, empty frame.
        val opening = agent
        if (opening != null) synchronized(following) { following[opening] = (following[opening] ?: 0) + 1 }
        CoreStart.then {
            if (isDestroyed) return@then
            listening = Core.observe(::heard)
            early = Core.observeEarly { event -> if (event is Event.Rows) transcript.early(event.content) }
            opening?.let(::open)
            main.post {
                askFacts()
                askDefaults()
            }
        }
    }

    /** Asks the core to follow [agent]'s conversation. A preview build's fixture opens its own instead. */
    protected open fun open(agent: String) {
        Calls.send(Request.OpenConversation(RequestOpenConversationInner(agent))) { outcome ->
            if (outcome is Outcome.Failed) composer.say(outcome.content.message)
        }
    }

    /**
     * Called once, while the first frame that shows rows is being drawn: the screen is in use once that frame is up,
     * which is what Android's time to full display (and Play's start times) count to. The preview also says its start
     * time from here.
     */
    protected open fun rowsDrawn(count: Int) = reportFullyDrawn()

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!::composer.isInitialized) return
        outState.putString(AGENT, agent)
        outState.putString(DRAFT, composer.draft)
    }

    override fun onDestroy() {
        // Sent on to the New agent sheet before anything was made.
        if (!::transcript.isInitialized) return super.onDestroy()
        listening?.close()
        early?.close()
        watching?.close()
        transcript.close()
        speech.close()
        main.removeCallbacksAndMessages(null)
        if (isFinishing) agent?.let(::unfollow)
        super.onDestroy()
    }

    private fun heard(event: Event) {
        if (event is Event.Rows && event.content.agent == agent) {
            transcript.apply(event.content)
            composer.live(transcript.live)
            if (!rowsCame) {
                rowsCame = true
                loading.visibility = View.GONE
            }
            askAsks()
            render()
        }
    }

    // The header and the strips, from the session's facts and the run this screen follows.
    private fun render() {
        val to = agent
        val board = AppState.snapshot.board
        val card = board?.firstOrNull { it.id == to }
        val title = facts?.title ?: card?.title ?: getString(R.string.agents_agent_status_untitled_agent)
        // The launcher's shortcut to this conversation (redesign area 6), named again once its title is known.
        if (to != null && title != shortcutTitle) {
            shortcutTitle = title
            Shortcuts.opened(this, to, title, AppState.snapshot.open)
        }
        val children = if (to == null) 0 else board?.count { it.host == to } ?: 0
        header.show(
            title,
            ring = card?.ring,
            children = children,
            added = (facts?.diffInsertions ?: card?.diffInsertions)?.toInt(),
            removed = (facts?.diffDeletions ?: card?.diffDeletions)?.toInt(),
            status = facts?.status ?: card?.status,
            live = transcript.live,
            draft = to == null,
        )
        dock.strips(facts, transcript.live, editing)
        placeholder()
    }

    // What the empty box says typing does here, as the web's composer intent: an edit under way first, then a plan
    // waiting (the words are notes), then a question (the words answer it); otherwise the composer's own.
    private fun placeholder() {
        composer.hint(
            when {
                editing != null -> getString(R.string.chat_composer_intent_placeholder_edit)
                waiting.any { it.card.kind == CardRowKind.Plan } -> getString(R.string.chat_composer_intent_placeholder_plan)
                waiting.any { it.card.kind == CardRowKind.Question } -> getString(R.string.chat_composer_intent_placeholder_answer)
                else -> null
            },
        )
    }

    // The session's facts again, once per board the core says: one call at a time, and one more if the board moved on
    // while it was out.
    private fun askFacts() {
        val to = agent ?: return
        if (factsAsking) {
            factsAgain = true
            return
        }
        factsAsking = true
        readFacts(to) { outcome ->
            factsAsking = false
            if (outcome is Outcome.SessionFacts && to == agent) {
                facts = outcome.content.facts
                render()
            }
            if (factsAgain) {
                factsAgain = false
                askFacts()
            }
        }
    }

    /** The session's facts as the core reads them from the board. A preview build's fixture says its own. */
    protected open fun readFacts(agent: String, read: (Outcome) -> Unit) {
        Calls.send(Request.SessionFacts(RequestSessionFactsInner(agent)), read)
    }

    private fun askDefaults() {
        if (agent == null || defaults != null) return
        Calls.send(Request.SessionDefaults) { outcome -> if (outcome is Outcome.SessionDefaults) defaults = outcome.content }
    }

    // The cards waiting, again after rows changed: at most every ASKS_EVERY, so a streaming turn asks a few times a
    // second rather than with every patch.
    private fun askAsks() {
        val to = agent ?: return
        if (asksAsking) {
            asksAgain = true
            return
        }
        val wait = asksAt + ASKS_EVERY - SystemClock.uptimeMillis()
        asksAsking = true
        main.postDelayed({
            asksAt = SystemClock.uptimeMillis()
            Calls.send(Request.Asks(RequestAsksInner(to))) { outcome ->
                asksAsking = false
                if (outcome is Outcome.Asks && to == agent) {
                    waiting = outcome.content.asks
                    dock.asks(waiting)
                    placeholder()
                }
                if (asksAgain) {
                    asksAgain = false
                    askAsks()
                }
            }
        }, wait.coerceAtLeast(0))
    }

    private fun older() {
        agent?.let { Calls.send(Request.OlderRows(RequestOlderRowsInner(it))) }
    }

    // The composer's send: a steer into a live turn, a new conversation's first message (a fork's carrying where it was
    // cut from), or a message; an edit goes back to the edited message first, which its new words then replace. A booked
    // message (Send later) waits its time instead, so it is always a Send.
    private fun send(composed: Composed) {
        val to = agent
        val edit = editing
        if (to != null && edit != null && !transcript.live) {
            composer.busy(true)
            Calls.send(Request.Rewind(RequestRewindInner(to, edit.messageId))) { outcome ->
                if (outcome is Outcome.Failed) {
                    composer.busy(false)
                    composer.say(getString(R.string.chat_chat_fork_cut_rewind_failed))
                    return@send
                }
                editing = null
                render()
                val dropped = edit.drops - 1
                if (dropped > 0) toast(resources.getQuantityString(R.plurals.chat_transcript_view_edited_dropped, dropped, dropped.toString()))
                deliver(to, composed)
            }
            return
        }
        deliver(to, composed)
    }

    private fun deliver(to: String?, composed: Composed) {
        val booked = composed.options.sendAt != null || composed.options.sendAfter != null
        val request = if (to != null && transcript.live && !booked) {
            Request.Steer(RequestSteerInner(agent = to, text = composed.text, attachments = composed.attachments, mentions = composed.options.mentions))
        } else {
            Request.Send(RequestSendInner(agent = to, text = composed.text, attachments = composed.attachments, options = composed.options))
        }
        composer.busy(true)
        Calls.send(request) { outcome ->
            composer.busy(false)
            when (outcome) {
                is Outcome.Failed -> composer.say(outcome.content.message)
                is Outcome.Sent -> composer.sent(outcome.content.queued)
                else -> composer.sent()
            }
        }
    }

    private fun stop() {
        val to = agent ?: return
        Calls.send(Request.Stop(RequestStopInner(to))) { outcome ->
            if (outcome is Outcome.Failed) composer.say(outcome.content.message)
        }
    }

    override fun answer(answer: CardAnswer, failed: (String?) -> Unit) {
        Calls.send(Request.Answer(RequestAnswerInner(answer))) { outcome ->
            failed((outcome as? Outcome.Failed)?.content?.message)
            if (outcome !is Outcome.Failed) askAsks()
        }
    }

    override fun openPage(pageId: String) {
        val to = agent ?: return
        WebActivity.open(this, WebActivity.onSandbox("/agents/${Uri.encode(to)}/pages/${Uri.encode(pageId)}", AppState.snapshot.open))
    }

    override fun openOnWeb() {
        val to = agent ?: return
        CustomTabsIntent.Builder().setShowTitle(true).build()
            .launchUrl(this, Uri.parse("${BuildConfig.WEB_URL.trimEnd('/')}/agents/${Uri.encode(to)}"))
    }

    override fun showAsk(requestId: String) = dock.answer(requestId)

    override fun notes(): String = composer.draft

    override fun clearNotes() {
        composer.draft = ""
    }

    override fun showInChat(index: Int) {
        dock.fold()
        transcript.show(index)
    }

    override fun rowMenu(position: Int, text: CharSequence, select: () -> Unit) {
        val to = agent
        if (to == null) {
            messages.show(text, select, null, live = false, isolated = false)
            return
        }
        Calls.send(Request.MessageActions(RequestMessageActionsInner(to, position.toUInt()))) { outcome ->
            val actions = (outcome as? Outcome.MessageActions)?.content?.actions
            messages.show(text, select, actions, live = transcript.live, isolated = facts?.branch != null)
        }
    }

    override fun edit(actions: MessageActions) {
        val id = actions.messageId ?: return
        editing = Editing(id, actions.drops.toInt())
        composer.draft = actions.messageText.orEmpty()
        render()
    }

    override fun cancelEdit() {
        editing = null
        composer.draft = ""
        render()
    }

    override fun fork(actions: MessageActions, files: ForkFiles, draft: String?) {
        val from = agent ?: return
        // The fork's first message is written in the New agent sheet over the board.
        startActivity(NewAgent.intent(this, draft, ForkOf(from, actions.keep, files)))
    }

    override fun rewind(actions: MessageActions) {
        val to = agent ?: return
        val id = actions.messageId ?: return
        Calls.send(Request.Rewind(RequestRewindInner(to, id))) { outcome ->
            if (outcome is Outcome.Failed) {
                toast(getString(R.string.chat_chat_fork_cut_rewind_failed))
            } else {
                val dropped = actions.drops.toInt()
                toast(resources.getQuantityString(R.plurals.chat_transcript_view_went_back_dropped, dropped, dropped.toString()))
            }
        }
    }

    override fun carryOn() {
        val to = agent ?: return
        Calls.send(Request.Continue(RequestContinueInner(to))) { outcome -> failedSay(outcome) }
    }

    override fun restore() {
        val to = agent ?: return
        Calls.send(Request.Restore(RequestRestoreInner(listOf(to)))) { outcome -> failedSay(outcome) }
    }

    override fun land() {
        val to = agent ?: return
        Calls.send(Request.Land(RequestLandInner(to))) { outcome ->
            if (outcome is Outcome.Failed && outcome.content.code == "LAND_REFUSED") {
                toast("${getString(R.string.agents_agent_status_land_conflict)}: ${outcome.content.message}")
            } else {
                failedSay(outcome)
            }
        }
    }

    // The web's own screen for this agent's Changes, in the shared WebView.
    override fun review() {
        val to = agent ?: return
        val changes = getString(R.string.shared_changes)
        WebActivity.open(this, WebActivity.onSandbox("/agents/${Uri.encode(to)}?view=changes", AppState.snapshot.open), changes)
    }

    override fun stopJob(job: String) {
        val to = agent ?: return
        Calls.send(Request.StopJob(RequestStopJobInner(to, job))) { outcome ->
            if (outcome is Outcome.Failed) toast(getString(R.string.chat_chat_left_running_stop_failed))
        }
    }

    // Out of a wall the same turn keeps hitting: a new chat carrying this one, cut above the person's last words when
    // nothing answered them (they reopen in its composer), else the whole of it.
    override fun newChat() {
        val to = agent ?: return
        val last = transcript.view.adapter?.itemCount?.minus(1) ?: return
        if (last < 0) return
        Calls.send(Request.MessageActions(RequestMessageActionsInner(to, last.toUInt()))) { outcome ->
            val actions = (outcome as? Outcome.MessageActions)?.content?.actions ?: return@send
            fork(actions, ForkFiles.Now, actions.messageText.takeIf { !actions.whole })
        }
    }

    private fun showChats() {
        ChatsSheet(this, agent) { picked ->
            if (picked != agent) {
                startActivity(if (picked == null) NewAgent.intent(this) else intent(this, picked))
                // Switching, not stacking: back from the next chat is the board, as it is from this one.
                finish()
            }
        }.show(AppState.snapshot.board.orEmpty())
    }

    private fun showSession() {
        val to = agent ?: return
        val known = facts
        if (known != null) {
            SessionSheet(this, to, ::refresh) { finish() }.show(known, defaults, transcript.live)
            return
        }
        Calls.send(Request.SessionFacts(RequestSessionFactsInner(to))) { outcome ->
            val read = (outcome as? Outcome.SessionFacts)?.content?.facts ?: return@send
            facts = read
            SessionSheet(this, to, ::refresh) { finish() }.show(read, defaults, transcript.live)
        }
    }

    // Refresh: the newest page read again, and the session's facts and the sandbox's answers with it.
    private fun refresh() {
        val to = agent ?: return
        Calls.send(Request.CloseConversation(RequestCloseConversationInner(to))) { open(to) }
        defaults = null
        askDefaults()
        askFacts()
        askAsks()
    }

    private fun failedSay(outcome: Outcome) {
        if (outcome is Outcome.Failed) toast(outcome.content.message)
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    // Two screens can show one agent (opened again from the board, or a notification): the core stops following it
    // only when the last one closes, so closing one cannot empty the other.
    private fun unfollow(agent: String) {
        val last = synchronized(following) {
            val left = (following[agent] ?: 1) - 1
            if (left > 0) following[agent] = left else following.remove(agent)
            left <= 0
        }
        if (last) Calls.send(Request.CloseConversation(RequestCloseConversationInner(agent)))
    }

    override fun onResume() {
        super.onResume()
        Looks.refresh(this, madeIn)
    }

    companion object {
        const val EXTRA_AGENT = "agent"
        const val EXTRA_COMPOSE = "compose"
        private const val AGENT = "agent"
        private const val DRAFT = "draft"
        /** The least time between two asks for the waiting cards while rows change. */
        private const val ASKS_EVERY = 300L
        // How many screens follow each agent; guarded by itself, since a screen opening on a cold start counts in on the
        // thread that started the core.
        private val following = HashMap<String, Int>()

        /** [agent]'s conversation; [compose], words a page offered for it, added to its draft. */
        fun intent(context: Context, agent: String, compose: String? = null): Intent =
            Intent(context, ConversationActivity::class.java).apply {
                putExtra(EXTRA_AGENT, agent)
                compose?.let { putExtra(EXTRA_COMPOSE, it) }
            }
    }
}
