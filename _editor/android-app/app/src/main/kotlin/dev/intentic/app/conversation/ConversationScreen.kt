package dev.intentic.app.conversation

import android.net.Uri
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
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.board.CardWords
import dev.intentic.app.board.LinkBanner
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.board.bannerOf
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.AskElsewhere
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Booking
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Core
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Event
import dev.intentic.app.core.ForkFiles
import dev.intentic.app.core.ForkOf
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.LeftAnswer
import dev.intentic.app.core.LeftOver
import dev.intentic.app.core.MessageActions
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeSessionDefaultsInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestAnswerInner
import dev.intentic.app.core.RequestAnswerLeftInner
import dev.intentic.app.core.RequestAsksInner
import dev.intentic.app.core.RequestBookContinueInner
import dev.intentic.app.core.RequestBookWaitingInner
import dev.intentic.app.core.RequestCloseConversationInner
import dev.intentic.app.core.RequestContinueInner
import dev.intentic.app.core.RequestLandInner
import dev.intentic.app.core.RequestMessageActionsInner
import dev.intentic.app.core.RequestNextMessageInner
import dev.intentic.app.core.RequestOlderRowsInner
import dev.intentic.app.core.RequestOpenConversationInner
import dev.intentic.app.core.RequestReportMessageInner
import dev.intentic.app.core.RequestRequestLandInner
import dev.intentic.app.core.RequestRestoreInner
import dev.intentic.app.core.RequestRewindInner
import dev.intentic.app.core.RequestSendWaitingInner
import dev.intentic.app.core.RequestSendInner
import dev.intentic.app.core.RequestSessionFactsInner
import dev.intentic.app.core.RequestStopInner
import dev.intentic.app.core.RequestStopJobInner
import dev.intentic.app.core.RequestStopWatchingInner
import dev.intentic.app.core.RequestTakeBackInner
import dev.intentic.app.core.RequestWaitingInner
import dev.intentic.app.core.ReportReason
import dev.intentic.app.core.RowChange
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.WaitingMessage
import dev.intentic.app.core.WaitingWhy
import dev.intentic.app.core.WaitingWords
import dev.intentic.app.newagent.Ask
import dev.intentic.app.newagent.HandOver
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.newagent.Shortcuts
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.padForBars
import dev.intentic.app.web.WebActivity


/**
 * One agent's conversation, laid out as the approved mock's: its bar ([ChatHeader]) over its rows ([TranscriptList]),
 * moving away while they are read with the turn's prompt pinned under it and "↓ 3 new" over the dock ([Reading]); the
 * one-line strips and the deck of everything waiting on the person over the composer ([AskDock]); and the composer.
 * Two places hold one: [ConversationActivity], a screen of its own over the board, and the assistant-only shell
 * (`shell/AssistantShell.kt`), which is nothing else. [close] ends it.
 *
 * With [frame] it is that shell's: under the frame's bar, over its notice, and without what the access cannot use (the
 * composer's picks, a fork, other chats, its changes and landing).
 */
class ConversationScreen(
    private val activity: ComponentActivity,
    private val ui: Ui,
    override val agent: String,
    private val host: Host,
    private val frame: AssistantFrame? = null,
    place: Place? = null,
) : DockHost, MessageHost, WaitingHost, Composer.Chat {
    /** What the conversation asks of the place that shows it. The reads are the core's; a preview's fixture says its own. */
    interface Host {
        /** Starts [agent]'s rows coming; [failed] gets why they will not. */
        fun open(agent: String, failed: (String) -> Unit) = Calls.send(Request.OpenConversation(RequestOpenConversationInner(agent))) { outcome ->
            if (outcome is Outcome.Failed) failed(outcome.content.message)
        }

        /** The session's facts, as the core reads them from the board. */
        fun readFacts(agent: String, read: (Outcome) -> Unit) = Calls.send(Request.SessionFacts(RequestSessionFactsInner(agent)), read)

        /** What its next message starts from. */
        fun readStarts(agent: String, read: (Outcome) -> Unit) = Calls.send(Request.NextMessage(RequestNextMessageInner(agent)), read)

        /** The messages that wait in it, as the core reads them from the board and from what this phone still holds. */
        fun readWaiting(agent: String, read: (Outcome) -> Unit) = Calls.send(Request.Waiting(RequestWaitingInner(agent)), read)

        /** Called once, while the first frame that shows rows is being drawn: the screen is in use once that frame is up. */
        fun rowsDrawn(count: Int)

        /** This conversation is done with: back, or another one picked. */
        fun leave()
    }

    /** What the assistant-only shell puts round its one conversation: its [bar], and the [notice] of a link that is down. */
    class AssistantFrame(val bar: View, val notice: View)

    /** Where its reader is, for the screen that takes this one's place; null at its end. */
    val place: Place? get() = transcript.place

    /** The whole screen, for its place to add under a root the keyboard shrinks. */
    val view: View

    private val transcript: TranscriptList
    private val origin: OriginLine
    private val composer: Composer
    private val header: ChatHeader?
    private val dock: AskDock
    private val reading: Reading
    // What stands in the middle while there are no rows: how that is, and, where it would not open, the way to try again.
    private val loading: TextView
    private val again: TextView
    private val middle: LinearLayout
    private val link = LinkBanner(activity, ui, mends = { WebActivity.openSilent(activity, it) }).apply { padForBars(top = false, bottom = false) }
    private val sayLink = Runnable {
        linkOwed = false
        link.render(AppState.snapshot)
    }
    // [sayLink] is on its way (Handler.hasCallbacks says so only from Android 10).
    private var linkOwed = false
    private var refused: String? = null
    private var reached = false
    private val speech = Speech(activity.applicationContext) { dock.reading(it) }
    private val messages = MessageMenu(activity, this, speech, forks = frame == null)
    private val ages = AgeText(activity)
    private val turn = TurnLine(ui, ages)
    @Volatile private var closed = false
    @Volatile private var listening: AutoCloseable? = null
    @Volatile private var early: AutoCloseable? = null
    private val watching: AutoCloseable
    private val main = Handler(Looper.getMainLooper())

    private var facts: SessionFacts? = null
    private var defaults: OutcomeSessionDefaultsInner? = null
    private var editing: Editing? = null
    private var rowsCame = false
    private var shortcutTitle: String? = null
    private val factsRead = Reread { read -> host.readFacts(agent, read) }
    private val waitingRead = Reread { read -> host.readWaiting(agent, read) }
    private var held: List<WaitingWords> = emptyList()
    // What the next message starts from: asked when its card says the conversation moved, and once its cache has gone cold.
    private val starts = Reread { read -> host.readStarts(agent, read) }
    private var startsOf: BoardCard? = null
    private val startsCold = Runnable { askStarts() }
    private var asksAsking = false
    private var asksAgain = false
    private var asksAt = 0L
    private var waiting: List<AskCard> = emptyList()
    // Whether their answers may be the values of secrets.
    private var secrets = false
    // The card at the top of the deck, which words sent from the box answer.
    private var onTop: AskCard? = null
    // The box of a subagent's conversation stands: something is being written to it.
    private var writes = false
    private var sealed = false
    // The strip above the navigation bar's edge while no box stands there.
    private val foot = FrameLayout(activity).apply { padForBars(top = false) }

    init {
        transcript = TranscriptList(activity, ui, RowLook(activity), this, agent, ::older, host::rowsDrawn, alone = frame != null, isolated = { facts?.branch != null }, act = ::act, waiting = WaitingView(ui, this))
        origin = OriginLine(ui, transcript)
        place?.let(transcript::goBack)
        composer = Composer(activity, ui, ::send, ::stop, if (frame == null) Composer.Form.CONVERSATION else Composer.Form.ASSISTANT).apply {
            agent(this@ConversationScreen.agent)
            written = { dock.noted() }
            chat = this@ConversationScreen
            padForBars(top = false)
        }
        header = if (frame == null) ChatHeader(ui, host::leave, ::showChats, ::review, ::showSession) else null
        dock = AskDock(ui, this, assistant = frame != null)
        loading = ui.text("", Ui.Type.BODY, R.color.muted).apply {
            gravity = Gravity.CENTER
        }
        again = ui.button(activity.getString(R.string.ui_action_try_again), Ui.Tier.BORING) { open() }.apply { visibility = View.GONE }
        middle = ui.column(loading, again).apply {
            gravity = Gravity.CENTER
            setPadding(ui.dp(24), ui.dp(24), ui.dp(24), ui.dp(24))
            (again.layoutParams as LinearLayout.LayoutParams).apply {
                width = LinearLayout.LayoutParams.WRAP_CONTENT
                topMargin = ui.dp(12)
            }
        }
        // The rows fill the frame, under the bar that lies over them (Reading pads them once for it).
        val body = FrameLayout(activity).apply {
            addView(transcript.view, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            addView(origin.view)
            addView(middle, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        reading = Reading(ui, transcript, frame?.bar ?: checkNotNull(header)).apply { lay(body) }
        view = LowColumn(ui, writing = { ViewCompat.getRootWindowInsets(it)?.isVisible(WindowInsetsCompat.Type.ime()) == true }) { low ->
            composer.low(low)
            dock.low(low)
            turn.low(low)
            reading.low(low)
        }.apply { listOfNotNull(body, turn, frame?.notice ?: link, dock, foot, composer).forEach(::addView) }
        // What the New agent sheet or a share handed this conversation on its way here.
        HandOver.collect(agent, composer)
        var board: Any? = null
        var counts: Any? = null
        watching = AppState.watch { snapshot ->
            // Refused while the sandbox was out of reach: asked again by itself, once, when it is back.
            val back = snapshot.link == LinkState.Live
            if (back && !reached && refused != null) open()
            if (back && !reached && frame == null) {
                askDefaults()
                askStarts()
            }
            reached = back
            empty(snapshot)
            linked(snapshot)
            // What no commit holds yet is counted with the bar's tiles.
            if (snapshot.board !== board || snapshot.barCounts != counts) {
                board = snapshot.board
                counts = snapshot.barCounts
                val card = snapshot.board?.firstOrNull { it.id == agent }
                if (card != startsOf) {
                    startsOf = card
                    askStarts()
                }
                askFacts()
                askWaiting()
            }
            render()
        }
        // The conversation is asked for the moment the core is up, from the thread that started it on a cold start, so
        // its rows are on their way while this screen draws its first, empty frame.
        synchronized(following) { following[agent] = (following[agent] ?: 0) + 1 }
        CoreStart.then {
            if (closed) return@then
            listening = Core.observe(::heard)
            early = Core.observeEarly { event -> if (event is Event.Rows) transcript.early(event.content) }
            ask()
            main.post {
                askFacts()
                askWaiting()
                if (frame == null) askDefaults()
            }
        }
    }

    /**
     * The end of this view. [done] when the person is finished with the conversation, rather than its place being made
     * again (a rotation, a new look), which goes on with it: the core then stops following it, unless another screen
     * still shows it.
     */
    fun close(done: Boolean) {
        closed = true
        listening?.close()
        early?.close()
        watching.close()
        transcript.close()
        speech.close()
        main.removeCallbacksAndMessages(null)
        // Two screens can show one agent (opened again from the board, or a notification): closing one cannot empty the
        // other.
        val last = synchronized(following) {
            val left = (following[agent] ?: 1) - 1
            if (left > 0) following[agent] = left else following.remove(agent)
            left <= 0
        }
        if (done && last) Calls.send(Request.CloseConversation(RequestCloseConversationInner(agent)))
    }

    /** Words, files or a start by voice handed over from outside (a share, a shortcut): in the box, never sent by themselves. */
    fun take(ask: Ask) {
        stand()
        composer.take(ask)
    }

    /** Words a page offered for this conversation: beside its draft, never sent by themselves. */
    fun offer(words: String) {
        stand()
        composer.add(words)
    }

    // The box, where a subagent's conversation has none yet.
    private fun stand() {
        writes = true
        render()
    }

    private fun open() {
        refused = null
        empty(AppState.snapshot)
        ask()
    }

    private fun ask() = host.open(agent) { why ->
        if (!closed) {
            // With rows on screen (Try again came late), the line over the box says it.
            if (rowsCame) composer.say(why) else refused = why
            empty(AppState.snapshot)
        }
    }

    // How the link stands, over the dock, once there are rows to read under it: these may be old, and a message would
    // wait. The middle says it before that. Said after a moment, since a link comes up in less on most openings; taken
    // back at once.
    private fun linked(snapshot: Snapshot) {
        if (frame != null) return
        val banner = bannerOf(snapshot.link, snapshot.openSandbox?.name, activity, ages)
        if (banner == null || link.visibility == View.VISIBLE) {
            main.removeCallbacks(sayLink)
            linkOwed = false
            link.render(snapshot)
        } else if (!linkOwed && (rowsCame || transcript.waits || banner.signInAgain || banner.passkey != null)) {
            linkOwed = true
            main.postDelayed(sayLink, LINK_GRACE)
        }
    }

    // What the middle says while there are no rows: how the link stands before they came, so a conversation opened offline
    // is never a blank screen, and a greeting where nothing was ever said to the assistant.
    private fun empty(snapshot: Snapshot) {
        val unspoken = frame != null && !transcript.waits && if (rowsCame) transcript.count == 0 else snapshot.assistant?.opened == false
        val failed = refused?.takeIf { !rowsCame }
        val said = when {
            failed != null -> "${activity.getString(R.string.chat_chat_pane_turns_couldnt_open)}\n$failed"
            unspoken -> activity.getString(R.string.chat_chat_pane_plain_start_conversation)
            rowsCame || transcript.waits -> null
            frame != null -> activity.getString(R.string.chat_chat_transcript_skeleton_loading_conversation)
            else -> bannerOf(snapshot.link, snapshot.openSandbox?.name, activity, ages)?.text ?: activity.getString(R.string.ui_status_loading)
        }
        middle.visibility = if (said == null) View.GONE else View.VISIBLE
        again.visibility = if (failed == null) View.GONE else View.VISIBLE
        if (said != null && loading.text.toString() != said) loading.text = said
    }

    private fun heard(event: Event) {
        if (event is Event.Turn && event.content.agent == agent) turn.show(event.content.now)
        // A message this phone held that the sandbox turned away is one of the draft's, and waits no more.
        if (event is Event.Draft && event.content.agent == agent) askWaiting()
        if (event is Event.Rows && event.content.agent == agent) {
            transcript.apply(event.content)
            composer.live(transcript.live)
            if (!rowsCame) {
                rowsCame = true
                refused = null
                linked(AppState.snapshot)
                // Which cards these rows do not have is known only now.
                askFacts()
            }
            empty(AppState.snapshot)
            askAsks()
            // A row more or fewer can be one that waited; a run under way only changes the ones it has, many times a second.
            if (event.content.change !is RowChange.Changed) askWaiting()
            render()
        }
    }

    // The header and the strips, from the session's facts and the run this screen follows.
    private fun render() {
        val board = AppState.snapshot.board
        val card = board?.firstOrNull { it.id == agent }
        val words = AppState.snapshot.words
        val title = facts?.title ?: card?.title ?: activity.getString(words.untitledAgent)
        // The launcher's shortcut to this conversation (redesign area 6), named again once its title is known. None to the
        // assistant: the app opens on it.
        if (header != null && title != shortcutTitle) {
            shortcutTitle = title
            Shortcuts.opened(activity, agent, title, AppState.snapshot.open)
        }
        header?.show(
            title,
            ring = card?.ring,
            children = board?.count { it.host == agent } ?: 0,
            added = (facts?.diffInsertions ?: card?.diffInsertions)?.toInt(),
            removed = (facts?.diffDeletions ?: card?.diffDeletions)?.toInt(),
            status = facts?.status ?: card?.status,
            live = transcript.live,
            separate = facts?.keptSeparate ?: (card?.keptSeparate == true),
            words = words,
        )
        val role = AppState.snapshot.openSandbox?.role
        if (frame == null) origin.show(facts?.cameFrom)
        // A subagent is its parent's to direct (`ChatSubagentBar.vue`): the box comes when the reader asks for it, or has
        // something in it already.
        if (!composer.blank || editing != null) writes = true
        val boxed = writes || frame != null || facts?.parent == null
        composer.visibility = if (boxed) View.VISIBLE else View.GONE
        foot.visibility = if (boxed) View.GONE else View.VISIBLE
        dock.strips(facts, card, transcript.live, editing, ships = SandboxSheet.atLeast(role, "maintainer"), answers = frame != null || SandboxSheet.atLeast(role, "collaborator"), words = words, boxed = boxed)
        waits()
        placeholder()
    }

    private fun waits() = transcript.waiting(held, composer.reopens, parked = waiting.isNotEmpty())

    // Private to others: the web's page says so, and asks to be let in.
    private fun gate() {
        if (sealed || closed) return
        sealed = true
        openOnWeb()
        host.leave()
    }

    // What Send does here, as the web's composer intent: an edit under way first, then the card at the top of the deck,
    // which the words answer (a plan's are notes that keep it planning), then a card only its presses answer, behind
    // which they wait; otherwise the composer's own. The empty box and Send say it.
    private fun placeholder() {
        val card = answering()
        when {
            editing != null -> composer.intent(activity.getString(AppState.snapshot.words.askAgain))
            card?.card?.kind == CardRowKind.Plan ->
                composer.intent(activity.getString(R.string.chat_composer_intent_placeholder_plan), activity.getString(R.string.chat_composer_intent_hint_plan))
            card != null ->
                composer.intent(activity.getString(R.string.chat_composer_intent_placeholder_answer), activity.getString(R.string.chat_composer_intent_hint_answer))
            waiting.isNotEmpty() -> composer.intent(activity.getString(R.string.chat_composer_intent_placeholder_parked))
            else -> composer.intent(null)
        }
    }

    // The card the composer's words answer: the one at the top of the deck, where it takes words from here.
    private fun answering(): AskCard? = onTop?.takeIf { OwnWords.answers(it.card, secrets) }

    override fun onTop(ask: AskCard?) {
        onTop = ask
        placeholder()
    }

    override fun writeAnswer() {
        stand()
        composer.focusBox()
    }

    override fun sendBox(): Boolean = composer.rides.also { if (it) composer.go() }

    private fun askFacts() = factsRead.ask { outcome ->
        if (outcome is Outcome.SessionFacts) {
            facts = outcome.content.facts
            if (facts?.sealed == true && frame == null) return@ask gate()
            composer.session(facts)
            render()
        }
    }

    private fun askWaiting() = waitingRead.ask { outcome ->
        if (outcome is Outcome.Waiting && !closed) {
            held = outcome.content.waiting
            render()
            empty(AppState.snapshot)
        }
    }

    private fun askStarts() {
        if (frame != null) return
        main.removeCallbacks(startsCold)
        starts.ask { outcome ->
            if (outcome !is Outcome.NextMessage || closed) return@ask
            composer.starts(outcome.content.next)
            main.removeCallbacks(startsCold)
            outcome.content.againAt?.let { main.postDelayed(startsCold, (it.toLong() - System.currentTimeMillis()).coerceAtLeast(1_000)) }
        }
    }

    private fun askDefaults() {
        // Out of reach, the sandbox did not say.
        if (defaults?.landsByDefault != null) return
        Calls.send(Request.SessionDefaults) { outcome -> if (outcome is Outcome.SessionDefaults) defaults = outcome.content }
    }

    // The cards waiting, again after rows changed: at most every ASKS_EVERY, so a streaming turn asks a few times a
    // second rather than with every patch.
    private fun askAsks() {
        if (asksAsking) {
            asksAgain = true
            return
        }
        val wait = asksAt + ASKS_EVERY - SystemClock.uptimeMillis()
        asksAsking = true
        main.postDelayed({
            asksAt = SystemClock.uptimeMillis()
            Calls.send(Request.Asks(RequestAsksInner(agent))) { outcome ->
                asksAsking = false
                if (outcome is Outcome.Asks) {
                    waiting = outcome.content.asks
                    secrets = outcome.content.secrets
                    dock.asks(waiting, secrets)
                    waits()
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
        Calls.send(Request.OlderRows(RequestOlderRowsInner(agent)))
    }

    // The composer's send: an answer to the card at the top of the deck, a steer into a live turn, a new conversation's first message (a fork's carrying where it was
    // cut from), or a message; an edit goes back to the edited message first, which its new words then replace. A booked
    // message (Send later) waits its time instead, so it is always a Send.
    private fun send(composed: Composed) {
        val edit = editing
        if (edit != null && !transcript.live) {
            composer.busy(true)
            Calls.send(Request.Rewind(RequestRewindInner(agent, edit.messageId))) { outcome ->
                if (outcome is Outcome.Failed) {
                    composer.busy(false)
                    composer.say(activity.getString(R.string.chat_chat_fork_cut_rewind_failed))
                    return@send
                }
                editing = null
                render()
                val dropped = edit.drops - 1
                if (dropped > 0) toast(activity.resources.getQuantityString(R.plurals.chat_transcript_view_edited_dropped, dropped, dropped.toString()))
                deliver(composed)
            }
            return
        }
        val card = answering()
        val said = card?.let { OwnWords.answer(it, composed.text, composed.attachments, dock.picked(it.card.requestId)) }
        if (edit == null && !composed.booked && card != null && said != null) return reply(card, said)
        val left = facts?.left?.takeIf { edit == null && !composed.booked && !transcript.live }
        val given = left?.let(LeftDrafts::given).orEmpty()
        if (left != null && given.isNotEmpty()) return along(composed, left, given)
        deliver(composed)
    }

    // The words with the answers given so far to what the last reply left, which this message takes with it whatever it says:
    // the turn it opens takes the questions off the screen.
    private fun along(composed: Composed, left: LeftOver, given: List<LeftAnswer>) {
        composer.busy(true)
        Calls.send(Request.AnswerLeft(RequestAnswerLeftInner(agent, given, note = composed.text, attachments = composed.attachments, options = composed.options))) { outcome ->
            composer.busy(false)
            if (outcome is Outcome.Failed) return@send composer.refused(activity.whyUnanswered(outcome.content))
            composer.sent()
            askWaiting()
            LeftDrafts.forget(left.run)
            dock.took(DeckItem.leftOf(left.run))
            askFacts()
        }
    }

    // The words answer [card], and the turn goes on with them: sent as a message they would wait behind it.
    private fun reply(card: AskCard, said: CardAnswer) {
        composer.busy(true)
        answer(said) { failed ->
            composer.busy(false)
            if (failed != null) return@answer composer.refused(failed)
            composer.sent()
            dock.took(card.card.requestId)
        }
    }

    private fun deliver(composed: Composed) {
        composer.busy(true)
        Calls.send(Request.Send(RequestSendInner(agent = agent, text = composed.text, attachments = composed.attachments, options = composed.options))) { outcome ->
            composer.busy(false)
            when (outcome) {
                is Outcome.Failed -> composer.refused(outcome.content.message)
                else -> composer.sent()
            }
            askWaiting()
            // An edit sent into a live turn steers it instead, and is over all the same: the box is the draft's again.
            if (outcome !is Outcome.Failed && editing != null) {
                editing = null
                render()
            }
        }
    }

    private fun stop() {
        Calls.send(Request.Stop(RequestStopInner(agent))) { outcome ->
            if (outcome is Outcome.Failed) composer.say(outcome.content.message)
        }
    }

    override fun answer(answer: CardAnswer, failed: (String?) -> Unit) {
        Calls.send(Request.Answer(RequestAnswerInner(answer))) { outcome ->
            // A wallet that asks for a passkey is approved on the web's card.
            if ((outcome as? Outcome.Failed)?.content?.code == APPROVE_ON_WEB) openOnWeb()
            failed((outcome as? Outcome.Failed)?.content?.let(activity::whyUnanswered))
            if (outcome !is Outcome.Failed) askAsks()
        }
    }

    override fun answerLeft(answers: List<LeftAnswer>, done: (failed: String?, sent: Boolean) -> Unit) {
        val at = composer.reopens
        Calls.send(Request.AnswerLeft(RequestAnswerLeftInner(agent, answers, options = composer.options.copy(sendAt = at?.toDouble(), sendAtReopen = at != null)))) { outcome ->
            done((outcome as? Outcome.Failed)?.content?.let(activity::whyUnanswered), outcome is Outcome.Sent)
            if (outcome !is Outcome.Failed) askFacts()
        }
    }

    override fun waitsUntil(): String? = composer.reopens?.let { ages.clock(it, System.currentTimeMillis()) }

    override fun openAsk(ask: AskElsewhere) {
        if (ask.above == true) return openOnWeb()
        val need = ask.need
        if (need == null) activity.startActivity(ConversationActivity.intent(activity, ask.agent))
        else WebActivity.open(activity, WebActivity.onSandbox("/needs/${Uri.encode(need)}", AppState.snapshot.open))
    }

    override fun openPage(pageId: String) {
        WebActivity.open(activity, WebActivity.onSandbox("/agents/${Uri.encode(agent)}/pages/${Uri.encode(pageId)}", AppState.snapshot.open))
    }

    override fun openOnWeb() = openWeb("/agents/${Uri.encode(agent)}?view=whole", facts?.title ?: activity.getString(AppState.snapshot.words.untitledAgent))

    override fun openWeb(route: String) = openWeb(route, "")

    private fun openWeb(route: String, title: String) = WebActivity.open(activity, WebActivity.onSandbox(route, AppState.snapshot.open), title)

    override val owns: Boolean get() = AppState.snapshot.openSandbox?.role.let { it == null || it == "owner" }

    override fun openTerminal(requestId: String) =
        WebActivity.open(activity, WebActivity.onSandbox("/terminal?help=${Uri.encode(requestId)}", AppState.snapshot.open))

    override fun showAsk(requestId: String) = dock.answer(requestId)

    override fun notes(): String = OwnWords.said(composer.draft, composer.files).takeIf { composer.rides }.orEmpty()

    override fun clearNotes() = composer.sent()

    override fun showInChat(index: Int) {
        dock.fold()
        transcript.show(index)
    }

    override fun rowMenu(position: Int, text: CharSequence, select: () -> Unit) {
        Calls.send(Request.MessageActions(RequestMessageActionsInner(agent, position.toUInt()))) { outcome ->
            val actions = (outcome as? Outcome.MessageActions)?.content?.actions
            messages.show(text, select, actions, live = transcript.live, isolated = facts?.branch != null)
        }
    }

    override fun edit(actions: MessageActions) {
        val id = actions.messageId ?: return
        editing = Editing(id, actions.drops.toInt())
        composer.edit(actions.messageText.orEmpty())
        render()
    }

    override fun stopReading() = speech.stop()

    override fun cancelEdit() {
        editing = null
        composer.edited()
        render()
    }

    override fun fork(actions: MessageActions, files: ForkFiles, draft: String?) {
        // The fork's first message is written in the New agent sheet over the board.
        activity.startActivity(NewAgent.intent(activity, draft, ForkOf(agent, actions.keep, files)))
    }

    override fun rewind(actions: MessageActions) {
        val id = actions.messageId ?: return
        Calls.send(Request.Rewind(RequestRewindInner(agent, id))) { outcome ->
            if (outcome is Outcome.Failed) {
                toast(activity.getString(R.string.chat_chat_fork_cut_rewind_failed))
            } else {
                val dropped = actions.drops.toInt()
                toast(activity.resources.getQuantityString(R.plurals.chat_transcript_view_went_back_dropped, dropped, dropped.toString()))
            }
        }
    }

    override fun report(text: String, reason: ReportReason) {
        Calls.send(Request.ReportMessage(RequestReportMessageInner(reason, text))) { outcome ->
            toast(activity.getString(if (outcome is Outcome.Failed) R.string.chat_message_report_failed else R.string.chat_message_report_sent))
        }
    }

    // The press of a notice in the transcript (the core's notices): what it offers is named after `do:`.
    private fun act(what: String) {
        val watch = what.removePrefix(STOP_WATCH)
        when {
            watch != what -> Calls.send(Request.StopWatching(RequestStopWatchingInner(agent, watch))) { outcome -> failedSay(outcome) }
            what == "continue" -> carryOn()
            what == "model" -> composer.pickModel()
            what == "models" -> composer.connectModel()
            else -> openWhole()
        }
    }

    override fun carryOn() {
        Calls.send(Request.Continue(RequestContinueInner(agent))) { outcome -> failedSay(outcome) }
    }

    override fun sendWaiting(ids: List<String>) = press(Request.SendWaiting(RequestSendWaitingInner(agent, ids, composer.options)))

    override fun takeBack(message: WaitingMessage) = press(Request.TakeBack(RequestTakeBackInner(agent, message.id)))

    override fun bookWaiting(group: WaitingWords) = composer.later(change = group.why == WaitingWhy.Booked) { later ->
        press(Request.BookWaiting(RequestBookWaitingInner(agent, group.messages.map { it.id }, later.booking())))
    }

    override fun bookReopen(ids: List<String>, at: Long) =
        press(Request.BookWaiting(RequestBookWaitingInner(agent, ids, ComposerMenus.Later(at = at, reopen = true).booking())))

    override fun connectModel() = composer.connect()

    override fun openAgent(agent: String) {
        // The assistant-only shell shows its one conversation and no other.
        if (frame == null) activity.startActivity(ConversationActivity.intent(activity, agent))
    }

    private fun ComposerMenus.Later.booking() = Booking(at = at?.toDouble(), reopen = reopen, after = after, turn = false)

    // A press on what waits. Whatever comes of it is read again: refused, it may be because it waits no more.
    private fun press(request: Request) = Calls.send(request) { outcome ->
        if (outcome is Outcome.Failed) toast(activity.whyStays(outcome.content))
        askWaiting()
    }

    override fun carryOnLater(at: Long?, change: Boolean) {
        val book = { later: ComposerMenus.Later -> press(Request.BookContinue(RequestBookContinueInner(agent, later.booking()))) }
        if (at != null) book(ComposerMenus.Later(at = at, reopen = true)) else composer.later(change, facts?.press?.resetsAt?.toLong(), book)
    }

    override fun openWhole() = openOnWeb()

    // Up from the end past what is no agent's words: a person's message, a card, a notice.
    override fun lastReply(then: (String?) -> Unit) = lastReply(transcript.count - 1, then)

    private fun lastReply(from: Int, then: (String?) -> Unit) {
        if (from < 0) return then(null)
        Calls.send(Request.MessageActions(RequestMessageActionsInner(agent, from.toUInt()))) { outcome ->
            val actions = (outcome as? Outcome.MessageActions)?.content?.actions
            if (actions?.speech.isNullOrBlank()) lastReply(from - 1, then) else then(actions.words ?: actions.speech)
        }
    }

    override fun restore() {
        Calls.send(Request.Restore(RequestRestoreInner(listOf(agent)))) { outcome -> failedSay(outcome) }
    }

    override fun land() {
        Calls.send(Request.Land(RequestLandInner(agent))) { outcome ->
            CardWords.unlanded(activity, outcome)?.let(::toast)
        }
    }

    override fun requestLand() {
        Calls.send(Request.RequestLand(RequestRequestLandInner(agent))) { outcome ->
            if (outcome is Outcome.Failed) toast(activity.getString(R.string.agents_agent_card_couldnt_send_land_request)) else askFacts()
        }
    }

    // The web's own screen for this agent's Changes, in the shared WebView.
    override fun review() {
        val changes = activity.getString(R.string.shared_changes)
        WebActivity.open(activity, WebActivity.onSandbox("/agents/${Uri.encode(agent)}?view=changes", AppState.snapshot.open), changes)
    }

    override fun stopJob(job: String) {
        Calls.send(Request.StopJob(RequestStopJobInner(agent, job))) { outcome ->
            if (outcome is Outcome.Failed) toast(activity.getString(R.string.chat_chat_left_running_stop_failed))
        }
    }

    override fun stopWatching(watch: String) {
        Calls.send(Request.StopWatching(RequestStopWatchingInner(agent, watch))) { outcome ->
            if (outcome is Outcome.Failed) toast(activity.getString(R.string.chat_chat_left_running_stop_failed))
        }
    }

    override fun stopTurn() = stop()

    // Back where the reader came from it, else in this one's place.
    override fun openParent() {
        val parent = facts?.parent?.id ?: return
        if (synchronized(following) { parent !in following }) activity.startActivity(ConversationActivity.intent(activity, parent))
        host.leave()
    }

    // Out of a wall the same turn keeps hitting: a new chat carrying this one, cut above the person's last words when
    // nothing answered them (they reopen in its composer), else the whole of it.
    override fun newChat() {
        val last = transcript.count - 1
        if (last < 0) return
        Calls.send(Request.MessageActions(RequestMessageActionsInner(agent, last.toUInt()))) { outcome ->
            val actions = (outcome as? Outcome.MessageActions)?.content?.actions ?: return@send
            fork(actions, ForkFiles.Now, actions.messageText.takeIf { !actions.whole })
        }
    }

    private fun showChats() {
        ChatsSheet(activity, agent) { picked ->
            if (picked != agent) {
                activity.startActivity(if (picked == null) NewAgent.intent(activity) else ConversationActivity.intent(activity, picked))
                // Switching, not stacking: back from the next chat is the board, as it is from this one.
                host.leave()
            }
        }.show(AppState.snapshot.board.orEmpty())
    }

    private fun showSession() {
        val known = facts
        if (known != null) return session(known)
        Calls.send(Request.SessionFacts(RequestSessionFactsInner(agent))) { outcome ->
            val read = (outcome as? Outcome.SessionFacts)?.content?.facts ?: return@send
            facts = read
            session(read)
        }
    }

    private fun session(read: SessionFacts) {
        val snapshot = AppState.snapshot
        SessionSheet(activity, agent, snapshot.openSandbox?.role, host::leave)
            .show(read, snapshot.board?.firstOrNull { it.id == agent }, defaults, transcript.live)
    }

    private fun failedSay(outcome: Outcome) {
        if (outcome is Outcome.Failed) toast(outcome.content.message)
    }

    private fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    private companion object {
        /** The least time between two asks for the waiting cards while rows change. */
        const val ASKS_EVERY = 300L
        /** The core's code for a payment only the web's card can approve (`WALLET_APPROVE_ON_WEB`). */
        const val APPROVE_ON_WEB = "WALLET_APPROVE_ON_WEB"
        /** How long a link may be on its way before the line over the dock says so. */
        const val LINK_GRACE = 1_500L
        /** Before the id of the watch a notice's press stops. */
        const val STOP_WATCH = "stop-watch:"

        // How many screens follow each agent; guarded by itself, since a screen opening on a cold start counts in on the
        // thread that started the core.
        val following = HashMap<String, Int>()
    }
}

/** A read of the core asked for again and again: one call at a time, and one more if it was asked for while that was out. */
private class Reread(private val call: (read: (Outcome) -> Unit) -> Unit) {
    private var out = false
    private var again = false

    fun ask(read: (Outcome) -> Unit) {
        if (out) {
            again = true
            return
        }
        out = true
        again = false
        call { outcome ->
            out = false
            read(outcome)
            if (again) ask(read)
        }
    }
}
