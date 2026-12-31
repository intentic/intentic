package dev.intentic.app.newagent

import android.annotation.SuppressLint
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import dev.intentic.app.R
import dev.intentic.app.conversation.ChatsSheet
import dev.intentic.app.conversation.Composed
import dev.intentic.app.conversation.Composer
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.core.Calls
import dev.intentic.app.core.ForkOf
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.RequestSendInner
import dev.intentic.app.shell.Seed
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.Ui

/**
 * New agent, a sheet over the board (redesign area 6): the dock's one-line composer unrolled. It grows out of that line
 * and goes back into it ([Unroll]), over a plain scrim on the board, which stays drawn and laid out under it: its
 * grabber, then pills for where the agent goes (the open sandbox's logo and name, and where in it it runs) and the
 * choices its first message carries, then the [Composer] the conversation uses, in its sheet form. With no line on
 * screen (a share the app opened for) it slides in from the foot. It is built once the board's first frame is up, while
 * the main thread is idle, and kept: opening it lays nothing out, with the caret in the box and the keyboard coming up,
 * which carries the sheet with it frame by frame (`WindowInsetsAnimation`).
 *
 * Send closes it at once into the conversation's card, which the core puts at the top of Active the moment the message
 * is handed to it; the board brings the card into view. A refused send opens the sheet again with the words and files
 * back in it. Draft closes it into a card of the board's drafts instead, and frees the box for another; a press on that
 * card has it back here ([write]). Back, a tap on the scrim, or the sheet pulled down closes it; what was written stays as
 * the core's draft, as a conversation's does, is read in the line, and files stay staged.
 *
 * Opened by another app's share, who gets it is a pill of its own: the same words and files can go to a conversation
 * there already is ([ChatsSheet]) rather than a new agent, and Back goes to the app they came from. A fork's first
 * message has its own box ([Composer.fork]) and says over it which conversation it carries, until it is sent or its ×
 * lets that go.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class NewAgentSheet(private val activity: ComponentActivity, private val host: Host) : FrameLayout(activity) {
    /** What the sheet asks of the screen it lies over. */
    interface Host {
        /** The sheet came up ([up]) or is gone. */
        fun sheetShown(up: Boolean)

        /** The line it grows out of and goes back into, where one is on screen: else it slides in from the foot. */
        fun seed(): Seed?

        /** What is written here and not sent, for that line to show while the sheet is down. */
        fun drafted(words: String)

        /** Brings [agent]'s card on the board into view. */
        fun reveal(agent: String)

        /** Says something along the board's foot: the first message waits to be sent, or is kept as a draft. */
        fun say(text: String)

        /** Brings the draft about to be kept into view on the board, once it is there. */
        fun revealDrafts()

        /** Where on the screen the board's newest card stands, for the sheet to close into: the top of Active. */
        fun cardTop(): Int?

        /** Where the board's drafts begin, for a sheet that keeps one to close into. */
        fun draftsTop(): Int?

        /** Back to the app that shared something here, which this one covers. */
        fun goBack()
    }

    private val ui = Ui(activity)
    private val composer = Composer(activity, ui, ::send, {}, Composer.Form.SHEET)

    // What this makes, in the open sandbox's words: a new agent, or a new conversation.
    private val name get() = activity.getString(AppState.snapshot.words.newAgent)

    private val scrim = View(activity).apply {
        setBackgroundColor(ui.color(R.color.scrim))
        alpha = 0f
        contentDescription = activity.getString(R.string.ui_action_close)
        setOnClickListener { close() }
    }

    // Where it goes, the first of the pills over the words: the open sandbox's logo and name, and where in it it runs.
    private val logo = sandboxLogo(ui, "", size = LOGO).apply { (layoutParams as LinearLayout.LayoutParams).marginEnd = ui.dp(PILL_GAP) }
    private val whereName = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        maxWidth = ui.dp(WHERE_WIDTH)
        ellipsize = TextUtils.TruncateAt.END
    }
    private val where = pill(::pickWhere, logo, whereName, chevron()).apply {
        // The logo sits close in the round of its end.
        setPadding(ui.dp(LOGO_PAD), 0, ui.dp(PILL_PAD), 0)
        for (index in 0 until childCount) getChildAt(index).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    // A share may be for a conversation there already is: who gets it is a pill of its own then, before where.
    private val whoName = ui.text(name, Ui.Type.META, R.color.muted)
    private val who = pill(::pickWho, whoName, chevron())
    private val pills = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        clipToPadding = false
        setPadding(ui.dp(SIDE), 0, ui.dp(SIDE), 0)
        addView(ui.row(who, where, composer.labels))
    }

    // The conversation a fork carries into this agent, over its words as a staged file is, with the × that lets it go.
    private val forkName = ui.text("", Ui.Type.ITEM).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    private val forkLine = ui.row(
        ImageView(activity).apply {
            setImageDrawable(ui.icon(R.drawable.ic_msg_fork, R.color.muted))
            scaleType = ImageView.ScaleType.FIT_CENTER
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(FORK_GLYPH), ui.dp(FORK_GLYPH)).apply { marginEnd = ui.dp(8) }
        },
        forkName,
        ui.iconButton(R.drawable.ic_clear, activity.getString(R.string.ui_action_remove)) { forkOver(keep = true) }.apply {
            setImageDrawable(ui.icon(R.drawable.ic_clear, R.color.muted))
            layoutParams = LinearLayout.LayoutParams(ui.dp(44), ui.dp(TARGET))
        },
    ).apply { visibility = View.GONE }

    private val handle = ui.handle().apply {
        (layoutParams as LinearLayout.LayoutParams).apply {
            topMargin = 0
            bottomMargin = 0
        }
    }

    // The sheet (the mock's `.sheet.compose`): the overlay, 24 round at the top, 8 16 26 inside: the pills, the words and
    // the composer's row of presses.
    private val card = ui.column(handle, forkLine, pills, composer).apply {
        background = ui.sheetFace()
        setPadding(ui.dp(SIDE), ui.dp(TOP), ui.dp(SIDE), ui.dp(FOOT))
        isClickable = true
        ViewCompat.setAccessibilityPaneTitle(this, name)
        clipChildren = false
        clipToPadding = false
        // The pills are 28 tall in targets of 48, which reach under the grabber and over the words. Scrolled, they run to
        // the sheet's own sides.
        pills.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            topMargin = ui.dp(PILLS_TOP)
            bottomMargin = ui.dp(PILLS_FOOT)
            marginStart = -ui.dp(SIDE)
            marginEnd = -ui.dp(SIDE)
        }
        // The targets of the composer's row reach into the sheet's own room at its sides and under it.
        composer.setPadding(ui.dp(SIDE), 0, ui.dp(SIDE), 0)
        composer.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            marginStart = -ui.dp(SIDE)
            marginEnd = -ui.dp(SIDE)
            bottomMargin = -composer.under
        }
    }

    // What the status bar and the keyboard take from the sheet's height, whether it is up, and whether it leaves the sheet low.
    private var taken = 0
    private var typing = false
    private var low = false

    // What lifts the sheet over the keyboard, apart from the sheet's own slide in and out. A sheet with no room for all it
    // holds (large type, a long message under a tall keyboard, the phone held sideways) keeps its rows and scrolls its
    // words, where it used to push its head off the top of the screen.
    private val lifter = object : FrameLayout(activity) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val room = (MeasureSpec.getSize(heightMeasureSpec) - taken).coerceAtLeast(0)
            low(typing && room < ui.dp(LowColumn.LEAST))
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
            val tight = card.measuredHeight > room
            (composer.layoutParams as LinearLayout.LayoutParams).weight = if (tight) 1f else 0f
            composer.tight(tight)
            if (tight) card.measure(MeasureSpec.makeMeasureSpec(card.measuredWidth, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(room, MeasureSpec.AT_MOST))
        }
    }.apply {
        clipChildren = false
        addView(card, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    }

    // The sheet out of the dock's line and back into it.
    private val unroll = Unroll(ui, card, composer.box, composer.corner) { listOf(handle, forkLine, pills).filter { it.visibility == View.VISIBLE } + composer.rest }

    /** Whether the sheet is up. */
    var showing = false
        private set

    private var fork: ForkOf? = null
    // Opened by another app's share: Back is that app, and the first pill picks who gets it.
    private var shared = false
        set(value) {
            field = value
            who.visibility = if (value) View.VISIBLE else View.GONE
        }
    private var shownSandbox: String? = AppState.snapshot.open
    private var live = AppState.snapshot.link is LinkState.Live
    private var watching: AutoCloseable? = null
    private var bars = androidx.core.graphics.Insets.NONE
    private var insets: WindowInsetsCompat? = null
    private var animating = false
    // After a Send: the cards the board held, so the one the core puts there for it is known when it comes.
    private var awaiting: Set<String>? = null

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            val elsewhere = shared
            close()
            if (elsewhere) host.goBack()
        }

        // The sheet follows the predictive gesture down a little while it says it would close.
        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            card.translationY = backEvent.progress * ui.px(BACK_PEEK)
        }

        override fun handleOnBackCancelled() {
            card.animate().translationY(0f).setDuration(SETTLE_MS).start()
        }
    }

    init {
        visibility = INVISIBLE
        clipChildren = false
        addView(scrim, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(unroll, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        addView(lifter, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        composer.choicesChanged = ::drawWhere
        composer.drafted = ::park
        composer.written = { if (!showing) host.drafted(composer.unsent) }
        shared = false
        card.setOnTouchListener(Pull())
        drawWhere()
        ViewCompat.setOnApplyWindowInsetsListener(this) { _, next ->
            insets = next
            val edges = next.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            if (edges != bars) {
                bars = edges
                pad()
            }
            typing = next.isVisible(WindowInsetsCompat.Type.ime())
            val now = edges.top + covered(next)
            if (now != taken) {
                // Only a sheet that has to shrink for it, or had to, is measured again.
                val had = lifter.height - taken
                taken = now
                if (low || card.height >= minOf(had, lifter.height - now)) lifter.requestLayout()
            }
            if (!animating) lift(next)
            next
        }
        // The keyboard's own animation moves the sheet, a frame at a time; nothing is laid out again for it.
        ViewCompat.setWindowInsetsAnimationCallback(this, object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
            override fun onPrepare(animation: WindowInsetsAnimationCompat) {
                if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) animating = true
            }

            override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>): WindowInsetsCompat {
                if (running.any { it.typeMask and WindowInsetsCompat.Type.ime() != 0 }) lift(insets)
                return insets
            }

            override fun onEnd(animation: WindowInsetsAnimationCompat) {
                if (animation.typeMask and WindowInsetsCompat.Type.ime() == 0) return
                animating = false
                insets?.let(::lift)
            }
        })
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        activity.onBackPressedDispatcher.addCallback(back)
        watching = AppState.watch(::seen)
        requestApplyInsets()
    }

    override fun onDetachedFromWindow() {
        watching?.close()
        watching = null
        back.remove()
        super.onDetachedFromWindow()
    }

    /**
     * Up over the board with [ask]'s words and files added, the caret in the box and the keyboard coming up: out of the
     * dock's line where that is on screen, else from the foot.
     */
    fun open(ask: Ask = Ask(), animate: Boolean = true) {
        ask.fork?.let { fork(it, ask.words) }
        if (ask.apart) alone()
        if (ask.shared) shared = true
        if (!showing) {
            showing = true
            composer.catchUp()
            back.isEnabled = true
            visibility = VISIBLE
            host.sheetShown(true)
            removeCallbacks(over)
            card.animate().cancel()
            unroll.stop()
            card.scaleX = 1f
            card.scaleY = 1f
            card.alpha = 1f
            scrim.animate().cancel()
            // A sheet not laid out yet has nothing to grow into.
            val seed = if (animate && card.height > 0) host.seed() else null
            if (seed != null) {
                card.translationY = 0f
                unroll.open(seed)
                scrim.animate().alpha(1f).setDuration(OPEN_MS).start()
            } else if (animate) {
                card.translationY = (card.height.takeIf { it > 0 } ?: ui.dp(GUESS)).toFloat()
                card.animate().translationY(0f).setDuration(OPEN_MS).setInterpolator(DecelerateInterpolator(2f)).start()
                scrim.animate().alpha(1f).setDuration(OPEN_MS).start()
            } else {
                // Opened with the app (a share, a shortcut): up in the first frame the app draws.
                card.translationY = 0f
                scrim.alpha = 1f
            }
        }
        composer.take(if (ask.fork != null) Ask() else ask)
    }

    /** Down: the keyboard with it, what was written kept as the draft, the files left staged. */
    fun close() {
        if (!showing) return
        showing = false
        shared = false
        back.isEnabled = false
        composer.leave()
        // One with something written stays as it is, to come back to. With nothing written there is only the fork itself to
        // lose, and the next New agent is nobody's fork.
        if (fork != null && composer.blank) forkOver(keep = false)
        if (composer.blank) composer.freshOver()
        host.drafted(composer.unsent)
        card.animate().cancel()
        val seed = host.seed()
        if (seed != null) {
            unroll.close(seed, ::gone)
        } else {
            unroll.stop()
            card.animate().translationY(card.height.toFloat()).setDuration(CLOSE_MS).setInterpolator(AccelerateInterpolator()).withEndAction(::gone).start()
        }
        scrim.animate().alpha(0f).setDuration(CLOSE_MS).start()
    }

    private val over = Runnable(::gone)

    private fun gone() {
        if (showing) return
        visibility = INVISIBLE
        card.translationY = 0f
        card.scaleX = 1f
        card.scaleY = 1f
        card.alpha = 1f
        host.sheetShown(false)
    }

    // ---- Sending.

    // The first message: the sheet closes into its card at once, which the core puts at the top of Active as it takes
    // the message; a refused send opens it again with the words and files back.
    private fun send(composed: Composed) {
        val taken = composer.take()
        val cut = fork
        if (cut != null) forkOver(keep = false)
        awaiting = AppState.snapshot.board.orEmpty().mapTo(HashSet()) { it.id }
        collapse(host.cardTop())
        val request = RequestSendInner(agent = null, text = composed.text, attachments = composed.attachments, forkOf = cut, options = composed.options)
        Calls.send(Request.Send(request)) { outcome ->
            when (outcome) {
                is Outcome.Failed -> {
                    awaiting = null
                    cut?.let { fork(it, null) }
                    composer.giveBack(taken, outcome.content.message)
                    open()
                }
                is Outcome.Sent -> {
                    composer.done(taken)
                    if (awaiting != null) reveal(outcome.content.agent)
                    if (outcome.content.queued) host.say(activity.getString(R.string.chat_chat_message_view_waiting_to_send))
                }
                else -> composer.done(taken)
            }
        }
    }

    // What was being written here is a draft of its own from now on.
    private fun alone() {
        if (fork != null) forkOver(keep = true)
        if (!composer.blank) composer.park { failed -> if (failed == null) host.say(activity.getString(R.string.chat_drafts_kept)) }
    }

    // Kept, not sent: the sheet closes into the board's drafts, where the card with its words is, and says so.
    private fun park() {
        host.revealDrafts()
        composer.park { failed ->
            if (failed == null) host.say(activity.getString(R.string.chat_drafts_kept)) else open()
        }
        collapse(host.draftsTop())
    }

    /** Up with [draft], one of the board's, in the box; whatever was being written here becomes a draft in its place. */
    fun write(draft: String) {
        // A fork's own words are a new agent's like any others once its box is needed.
        if (fork != null) forkOver(keep = true)
        composer.writeOn(draft)
        open()
    }

    // The sheet goes into the card at [top] of the screen: shrinking toward it as it fades, while the keyboard goes down.
    private fun collapse(top: Int?) {
        showing = false
        shared = false
        back.isEnabled = false
        composer.leave()
        host.drafted(composer.unsent)
        unroll.stop()
        val at = IntArray(2).also(card::getLocationOnScreen)[1]
        val target = top ?: (at - card.height)
        card.pivotX = card.width / 2f
        card.pivotY = 0f
        card.animate()
            .translationY((target - at).toFloat() + card.translationY)
            .scaleX(COLLAPSED_X)
            .scaleY(COLLAPSED_Y)
            .alpha(0f)
            .setDuration(COLLAPSE_MS)
            .setInterpolator(DecelerateInterpolator(1.5f))
            .start()
        // The scrim takes a press a while longer than it is seen. (2026-12-25) A second tap on Send fell on the board, on
        // whatever stood under it: it approved a plan.
        postDelayed(over, SEND_AGAIN_MS)
        scrim.animate().alpha(0f).setDuration(COLLAPSE_MS).start()
    }

    private fun reveal(agent: String) {
        awaiting = null
        host.reveal(agent)
    }

    // ---- A fork.

    private fun fork(of: ForkOf, words: String?) {
        val source = AppState.snapshot.board?.firstOrNull { it.id == of.conversationId }
        fork = of
        composer.fork(of.conversationId, words, source)
        val name = source?.title ?: activity.getString(AppState.snapshot.words.untitledAgent)
        val said = SpannableStringBuilder(activity.getString(R.string.chat_chat_fork_line_forked)).apply {
            setSpan(ForegroundColorSpan(ui.color(R.color.muted)), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            append(' ').append(ui.coded(name))
        }
        forkName.text = said
        forkLine.visibility = View.VISIBLE
    }

    // Sent, or let go: the box is New agent's own again. [keep] leaves what was written for the fork in it.
    private fun forkOver(keep: Boolean) {
        fork = null
        forkLine.visibility = View.GONE
        composer.forkOver(keep)
    }

    // ---- Who gets it, for a share.

    private fun pickWho() = ChatsSheet(activity, null) { picked -> if (picked != null) giveTo(picked) }.show(AppState.snapshot.board.orEmpty())

    // The words and files go into [agent]'s own box, where they are written on and sent.
    private fun giveTo(agent: String) {
        val taken = composer.take()
        close()
        HandOver.leave(agent) { box ->
            box.receive(taken)
            box.focusBox()
        }
        activity.startActivity(ConversationActivity.intent(activity, agent))
    }

    // ---- Over a screen made again (a phone that turns dark at dusk, the app ended behind the camera).

    /** What the sheet holds beyond the core's draft: that it is up, what was chosen, and a fork with its words. */
    fun save(): Bundle = Bundle().apply {
        putBoolean(UP, showing)
        putBoolean(SHARED, shared)
        putString(CHOSEN, composer.chosen)
        fork?.let {
            putAll(NewAgent.forkOut(it))
            putString(FORK_WORDS, composer.draft)
        }
    }

    fun restore(kept: Bundle) {
        NewAgent.forkIn(kept)?.let { fork(it, kept.getString(FORK_WORDS)) }
        composer.choose(kept.getString(CHOSEN))
        if (kept.getBoolean(UP)) open(Ask(shared = kept.getBoolean(SHARED)), animate = false)
    }

    /** The app is looked at again: a model connected on the web's page meanwhile is there to pick, and what was switched there shows. */
    fun resumed() {
        if (showing) composer.catchUp()
    }

    // ---- Where it goes.

    private fun drawWhere() {
        val snapshot = AppState.snapshot
        val name = snapshot.openSandbox?.name ?: activity.getString(R.string.sandbox_sandbox_switcher_sandboxes)
        val runs = composer.runsOn
        val said = if (runs != null) "$name · $runs" else name
        logo.show(name, snapshot.openSandbox?.logo)
        if (whereName.text.toString() != said) whereName.text = said
        where.contentDescription = "${activity.getString(R.string.chat_words_where_runs)}: $said"
    }

    // The sandboxes (with several) and where in the open one it runs: a sandbox picked here opens on the board under the
    // sheet too, and the words and files come along, out of the one before.
    private fun pickWhere() {
        val snapshot = AppState.snapshot
        // A fork carries a conversation of this sandbox, which no other holds.
        composer.where(if (fork == null) snapshot.sandboxes else emptyList(), snapshot.open) { picked ->
            val open = { Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = picked.id))) }
            if (picked.id == snapshot.open) open() else composer.letGo(open)
        }
    }

    private fun seen(snapshot: Snapshot) {
        if (snapshot.open != shownSandbox) {
            shownSandbox = snapshot.open
            // Its conversation is the last sandbox's.
            if (fork != null) forkOver(keep = false)
            // Picked here while the sheet is up: the words stay. Switched on the board meanwhile, or the sandbox the
            // app opened on: that sandbox's own draft.
            composer.sandboxChanged(carry = showing)
        }
        // A sandbox asleep, or one just signed in to, answers no read until its link is up.
        val wasLive = live
        live = snapshot.link is LinkState.Live
        if (live && !wasLive) composer.catchUp()
        drawWhere()
        if (whoName.text.toString() != name) {
            whoName.text = name
            ViewCompat.setAccessibilityPaneTitle(card, name)
        }
        val before = awaiting ?: return
        snapshot.board.orEmpty().firstOrNull { it.startedHere != null && it.id !in before }?.let { reveal(it.id) }
    }

    private fun pad() = card.setPadding(ui.dp(SIDE) + bars.left, ui.dp(TOP), ui.dp(SIDE) + bars.right, ui.dp(if (low) LOW_FOOT else FOOT) + bars.bottom)

    // A keyboard on a phone held sideways leaves a hand's breadth: the box shares its line with its presses, close over it.
    private fun low(on: Boolean) {
        if (on == low) return
        low = on
        composer.low(on)
        pills.visibility = if (on) View.GONE else View.VISIBLE
        pad()
    }

    // The sheet over the keyboard: lifted by what the keyboard covers above the navigation bar the sheet already pads.
    private fun lift(insets: WindowInsetsCompat) {
        lifter.translationY = -covered(insets).toFloat()
        unroll.moved()
    }

    private fun covered(insets: WindowInsetsCompat): Int {
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
        return (ime - nav).coerceAtLeast(0)
    }

    // A choice worded over the words, as the composer's own are ([Composer.labels]).
    private fun pill(act: () -> Unit, vararg parts: View) = ui.row(*parts).apply {
        minimumHeight = ui.dp(TARGET)
        setPadding(ui.dp(PILL_PAD), 0, ui.dp(PILL_PAD), 0)
        background = ui.pillFace()
        isClickable = true
        isFocusable = true
        setOnClickListener { act() }
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(PILL_GAP) }
    }

    private fun chevron() = ImageView(activity).apply {
        setImageDrawable(ui.icon(R.drawable.ic_chevron_down, R.color.muted))
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(ui.dp(CHEVRON), ui.dp(CHEVRON)).apply { marginStart = ui.dp(PILL_GAP) }
    }

    // The sheet pulled down by its head or any bare part of it, as its grabber promises: it follows the finger, and let go
    // a third of the way or with a flick it closes, else it settles back.
    private inner class Pull : View.OnTouchListener {
        private val slop = ViewConfiguration.get(activity).scaledTouchSlop
        private var from = 0f
        private var pulling = false
        private var speed: VelocityTracker? = null

        override fun onTouch(view: View, event: MotionEvent): Boolean {
            if (!showing) return true
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    from = event.rawY
                    pulling = false
                    speed = VelocityTracker.obtain()
                }
                MotionEvent.ACTION_MOVE -> {
                    val by = event.rawY - from
                    if (!pulling && by > slop) {
                        pulling = true
                        card.animate().cancel()
                        unroll.stop()
                    }
                    if (pulling) {
                        val down = (by - slop).coerceAtLeast(0f)
                        card.translationY = down
                        scrim.alpha = 1f - (down / card.height.coerceAtLeast(1)).coerceAtMost(1f)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> letGo(event.actionMasked == MotionEvent.ACTION_UP)
            }
            // The finger's own place, not one that moves with the sheet under it.
            speed?.let { tracker ->
                val own = MotionEvent.obtain(event).apply { setLocation(event.rawX, event.rawY) }
                tracker.addMovement(own)
                own.recycle()
            }
            return true
        }

        private fun letGo(lifted: Boolean) {
            val fling = speed?.run {
                computeCurrentVelocity(1000)
                yVelocity
            } ?: 0f
            speed?.recycle()
            speed = null
            if (!pulling) return
            pulling = false
            if (lifted && (card.translationY > card.height / 3f || fling > ui.px(FLICK))) return close()
            card.animate().translationY(0f).setDuration(SETTLE_MS).start()
            scrim.animate().alpha(1f).setDuration(SETTLE_MS).start()
        }
    }

    private companion object {
        const val UP = "up"
        const val SHARED = "shared"
        const val CHOSEN = "chosen"
        const val FORK_WORDS = "forkWords"
        const val FORK_GLYPH = 18
        /** How fast, in dp a second, a short pull closes the sheet. */
        const val FLICK = 800f
        /** The mock's `.sheet.compose`: 16 at the sides, 8 over the grabber, 26 under the row. */
        const val SIDE = 16
        const val TOP = 8
        const val FOOT = 26
        const val LOW_FOOT = 8
        const val TARGET = 48
        /** The pills' plates 8 under the grabber and 14 over the words, less what their targets reach past them. */
        const val PILLS_TOP = 8 - Ui.PILL_SLACK
        const val PILLS_FOOT = 12 - Ui.PILL_SLACK
        /** In a pill's sides, and between what it holds and the next one. */
        const val PILL_PAD = 10
        const val PILL_GAP = 6
        const val LOGO = 18
        const val LOGO_PAD = 5
        const val CHEVRON = 12
        const val WHERE_WIDTH = 180
        /** A height to slide up from before the sheet was ever laid out. */
        const val GUESS = 360
        const val OPEN_MS = 220L
        const val CLOSE_MS = 180L
        const val COLLAPSE_MS = 260L

        /** From Send, how long the board under the sheet takes no press: past a double tap's second. */
        const val SEND_AGAIN_MS = 450L
        const val SETTLE_MS = 120L
        const val BACK_PEEK = 64f
        const val COLLAPSED_X = 0.92f
        const val COLLAPSED_Y = 0.25f
    }
}
