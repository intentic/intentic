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
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.Ui

/**
 * New agent, a sheet over the board (redesign area 6, the approved mock's "New agent, over the board"): a plain scrim
 * over the board, which stays drawn and laid out under it, and the sheet up from the foot: its grabber; "New agent" and
 * where it goes (the open sandbox's logo and name, and where in it it runs, with a chevron that picks either); then
 * the [Composer] the conversation uses, in its sheet form. It is built once the board's first frame is up, while the
 * main thread is idle, and kept: opening it is a visibility and two RenderThread animations, with the caret in the box
 * and the keyboard coming up, which carries the sheet with it frame by frame (`WindowInsetsAnimation`).
 *
 * Send closes it at once into the conversation's card, which the core puts at the top of Active the moment the message
 * is handed to it; the board brings the card into view. A refused send opens the sheet again with the words and files
 * back in it. Back, a tap on the scrim, or the sheet pulled down closes it; what was written stays as the core's draft,
 * as a conversation's does, and files stay staged.
 *
 * Opened by another app's share, its title is a press: the same words and files can go to a conversation there already
 * is ([ChatsSheet]) rather than a new agent, and Back goes to the app they came from. A fork's first message has its own
 * box ([Composer.fork]) and says over it which conversation it carries, until it is sent or its × lets that go.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class NewAgentSheet(private val activity: ComponentActivity, private val host: Host) : FrameLayout(activity) {
    /** What the sheet asks of the screen it lies over. */
    interface Host {
        /** The sheet came up ([up]) or is gone: the board's own New agent hides under it while it is up. */
        fun sheetShown(up: Boolean)

        /** Brings [agent]'s card on the board into view. */
        fun reveal(agent: String)

        /** Says something along the board's foot: the first message waits to be sent. */
        fun say(text: String)

        /** Where on the screen the board's newest card stands, for the sheet to close into: the top of Active. */
        fun cardTop(): Int?

        /** Back to the app that shared something here, which this one covers. */
        fun goBack()
    }

    private val ui = Ui(activity)
    private val composer = Composer(activity, ui, ::send, {}, Composer.Form.SHEET)

    private val scrim = View(activity).apply {
        setBackgroundColor(ui.color(R.color.scrim))
        alpha = 0f
        contentDescription = activity.getString(R.string.ui_action_close)
        setOnClickListener { close() }
    }

    // The head: "New agent" on the left; where it goes on the right (the mock's `.where`: a 20dp logo, the name in the
    // muted ink, a 12dp chevron, 6 apart), one press inside a finger's target.
    private val title = ui.text(activity.getString(R.string.chat_words_new_agent), Ui.Type.HEADER).apply {
        ViewCompat.setAccessibilityHeading(this, true)
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }
    // A share may be for a conversation there already is: then the title is a press too, with the same chevron.
    private val whoChevron = chevron()
    private val who = ui.row(title, whoChevron).apply {
        minimumHeight = ui.dp(TARGET)
        background = ui.press(null, 12f)
        // Its words stand on the sheet's edge, its press a little past them.
        setPadding(ui.dp(WHO_PAD), 0, ui.dp(WHO_PAD), 0)
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = -ui.dp(WHO_PAD) }
        setOnClickListener { pickWho() }
    }
    private val logo = sandboxLogo(ui, "", size = LOGO).apply {
        // The mock's `.sbx-logo.xs`: an 11 px letter on the 20 px tile.
        ui.style(this, Ui.Type(LETTER, 600, 1f))
        (layoutParams as LinearLayout.LayoutParams).marginEnd = ui.dp(WHERE_GAP)
    }
    private val whereName = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        maxWidth = ui.dp(WHERE_WIDTH)
        ellipsize = TextUtils.TruncateAt.END
    }
    private val where = ui.row(logo, whereName, chevron()).apply {
        minimumHeight = ui.dp(TARGET)
        setPadding(ui.dp(8), 0, ui.dp(4), 0)
        background = ui.press(null, 12f)
        isClickable = true
        isFocusable = true
        setOnClickListener { pickWhere() }
        for (index in 0 until childCount) getChildAt(index).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val head = ui.row(who, View(activity).apply { layoutParams = LinearLayout.LayoutParams(0, 0, 1f) }, where)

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

    // The sheet (the mock's `.sheet.compose`): the overlay, 24 round at the top, 8 16 26 inside, its children 12 apart.
    private val card = ui.column(
        ui.handle().apply {
            (layoutParams as LinearLayout.LayoutParams).apply {
                topMargin = 0
                bottomMargin = 0
            }
        },
        head,
        forkLine,
        composer,
    ).apply {
        background = ui.sheetFace()
        setPadding(ui.dp(SIDE), ui.dp(TOP), ui.dp(SIDE), ui.dp(FOOT))
        isClickable = true
        ViewCompat.setAccessibilityPaneTitle(this, title.text)
        clipChildren = false
        clipToPadding = false
        // The head is a whole target tall; the rows round it are set back so its words keep the mock's rhythm.
        (head.layoutParams as LinearLayout.LayoutParams).topMargin = ui.dp(HEAD_TOP)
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

    /** Whether the sheet is up. */
    var showing = false
        private set

    private var fork: ForkOf? = null
    // Opened by another app's share: Back is that app, and the title picks who gets it.
    private var shared = false
        set(value) {
            field = value
            whoChevron.visibility = if (value) View.VISIBLE else View.GONE
            who.isClickable = value
            who.isFocusable = value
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
        addView(lifter, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        composer.choicesChanged = ::drawWhere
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

    /** Up over the board with [ask]'s words and files added, the caret in the box and the keyboard coming up. */
    fun open(ask: Ask = Ask(), animate: Boolean = true) {
        ask.fork?.let { fork(it, ask.words) }
        if (ask.shared) shared = true
        if (!showing) {
            showing = true
            composer.modelsOwed()
            back.isEnabled = true
            visibility = VISIBLE
            host.sheetShown(true)
            removeCallbacks(over)
            card.animate().cancel()
            card.scaleX = 1f
            card.scaleY = 1f
            card.alpha = 1f
            scrim.animate().cancel()
            if (animate) {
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
        card.animate().translationY(card.height.toFloat()).setDuration(CLOSE_MS).setInterpolator(AccelerateInterpolator()).withEndAction(::gone).start()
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
        collapse()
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

    // The sheet goes into the card: shrinking toward the top of Active as it fades, while the keyboard goes down.
    private fun collapse() {
        showing = false
        shared = false
        back.isEnabled = false
        composer.leave()
        val at = IntArray(2).also(card::getLocationOnScreen)[1]
        val target = host.cardTop() ?: (at - card.height)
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
        composer.fork(words, source)
        val name = source?.title ?: activity.getString(R.string.agents_agent_status_untitled_agent)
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

    /** The app is looked at again: a model connected on the web's page meanwhile is there to pick. */
    fun resumed() {
        if (showing) composer.modelsOwed()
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
        if (live && !wasLive) composer.modelsOwed()
        drawWhere()
        val before = awaiting ?: return
        snapshot.board.orEmpty().firstOrNull { it.startedHere != null && it.id !in before }?.let { reveal(it.id) }
    }

    private fun pad() = card.setPadding(ui.dp(SIDE) + bars.left, ui.dp(TOP), ui.dp(SIDE) + bars.right, ui.dp(if (low) LOW_FOOT else FOOT) + bars.bottom)

    // A keyboard on a phone held sideways leaves a hand's breadth: the box shares its line with its presses, close over it.
    private fun low(on: Boolean) {
        if (on == low) return
        low = on
        composer.low(on)
        pad()
    }

    // The sheet over the keyboard: lifted by what the keyboard covers above the navigation bar the sheet already pads.
    private fun lift(insets: WindowInsetsCompat) {
        lifter.translationY = -covered(insets).toFloat()
    }

    private fun covered(insets: WindowInsetsCompat): Int {
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
        return (ime - nav).coerceAtLeast(0)
    }

    private fun chevron() = ImageView(activity).apply {
        setImageDrawable(ui.icon(R.drawable.ic_chevron_down, R.color.muted))
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(ui.dp(CHEVRON), ui.dp(CHEVRON)).apply { marginStart = ui.dp(WHERE_GAP) }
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
        const val WHO_PAD = 8
        const val FORK_GLYPH = 18
        /** How fast, in dp a second, a short pull closes the sheet. */
        const val FLICK = 800f
        /** The mock's `.sheet.compose`: 16 at the sides, 8 over the grabber, 26 under the row. */
        const val SIDE = 16
        const val TOP = 8
        const val FOOT = 26
        const val LOW_FOOT = 8
        /** The grabber's 2 under it and the 12 gap, less what the head's target adds above its words. */
        const val HEAD_TOP = 0
        const val TARGET = 48
        const val LOGO = 20
        const val LETTER = 11f
        const val CHEVRON = 12
        const val WHERE_GAP = 6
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
