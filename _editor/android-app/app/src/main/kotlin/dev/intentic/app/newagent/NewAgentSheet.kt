package dev.intentic.app.newagent

import android.annotation.SuppressLint
import android.view.Gravity
import android.view.View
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
import dev.intentic.app.conversation.Composed
import dev.intentic.app.conversation.Composer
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
 * back in it. Back, or a tap on the scrim, closes it; what was written stays as the core's draft, as a conversation's
 * does, and files stay staged.
 */
@SuppressLint("ViewConstructor")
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
        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    private val logo = sandboxLogo(ui, "", size = LOGO).apply {
        // The mock's `.sbx-logo.xs`: an 11 px letter on the 20 px tile.
        ui.style(this, Ui.Type(LETTER, 600, 1f))
        (layoutParams as LinearLayout.LayoutParams).marginEnd = ui.dp(WHERE_GAP)
    }
    private val whereName = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        maxWidth = ui.dp(WHERE_WIDTH)
        ellipsize = android.text.TextUtils.TruncateAt.END
    }
    private val chevron = ImageView(activity).apply {
        setImageDrawable(ui.icon(R.drawable.ic_chevron_down, R.color.muted))
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(ui.dp(CHEVRON), ui.dp(CHEVRON)).apply { marginStart = ui.dp(WHERE_GAP) }
    }
    private val where = ui.row(logo, whereName, chevron).apply {
        minimumHeight = ui.dp(TARGET)
        setPadding(ui.dp(8), 0, ui.dp(4), 0)
        background = ui.press(null, 12f)
        isClickable = true
        isFocusable = true
        setOnClickListener { pickWhere() }
        for (index in 0 until childCount) getChildAt(index).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val head = ui.row(title, where)

    // The sheet (the mock's `.sheet.compose`): the overlay, 24 round at the top, 8 16 26 inside, its children 12 apart.
    private val card = ui.column(
        ui.handle().apply {
            (layoutParams as LinearLayout.LayoutParams).apply {
                topMargin = 0
                bottomMargin = 0
            }
        },
        head,
        composer,
    ).apply {
        background = ui.sheetFace()
        setPadding(ui.dp(SIDE), ui.dp(TOP), ui.dp(SIDE), ui.dp(FOOT))
        isClickable = true
        clipChildren = false
        clipToPadding = false
        // The head is a whole target tall; the rows round it are set back so its words keep the mock's rhythm.
        (head.layoutParams as LinearLayout.LayoutParams).topMargin = ui.dp(HEAD_TOP)
        composer.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    }

    // What lifts the sheet over the keyboard, apart from the sheet's own slide in and out.
    private val lifter = FrameLayout(activity).apply {
        clipChildren = false
        addView(card, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    }

    /** Whether the sheet is up. */
    var showing = false
        private set

    private var fork: ForkOf? = null
    private var shownSandbox: String? = AppState.snapshot.open
    private var live = AppState.snapshot.link is LinkState.Live
    private var watching: AutoCloseable? = null
    private var bars = androidx.core.graphics.Insets.NONE
    private var insets: WindowInsetsCompat? = null
    private var animating = false
    // After a Send: the cards the board held, so the one the core puts there for it is known when it comes.
    private var awaiting: Set<String>? = null

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = close()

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
        drawWhere()
        ViewCompat.setOnApplyWindowInsetsListener(this) { _, next ->
            insets = next
            val edges = next.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            if (edges != bars) {
                bars = edges
                card.setPadding(ui.dp(SIDE) + edges.left, ui.dp(TOP), ui.dp(SIDE) + edges.right, ui.dp(FOOT) + edges.bottom)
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
        ask.fork?.let { fork = it }
        ask.words?.let(composer::add)
        if (ask.files.isNotEmpty()) composer.stage(ask.files, ask.from)
        if (!showing) {
            showing = true
            composer.modelsOwed()
            back.isEnabled = true
            visibility = VISIBLE
            host.sheetShown(true)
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
        // Dictation takes the screen at once; the box takes the caret for what it hears.
        if (ask.dictate) composer.listen() else composer.focusBox()
    }

    /** Down: the keyboard with it, what was written kept as the draft, the files left staged. */
    fun close() {
        if (!showing) return
        showing = false
        back.isEnabled = false
        fork = null
        composer.leave()
        card.animate().translationY(card.height.toFloat()).setDuration(CLOSE_MS).setInterpolator(AccelerateInterpolator()).withEndAction(::gone).start()
        scrim.animate().alpha(0f).setDuration(CLOSE_MS).start()
    }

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
        awaiting = AppState.snapshot.board.orEmpty().mapTo(HashSet()) { it.id }
        collapse()
        val request = RequestSendInner(agent = null, text = composed.text, attachments = composed.attachments, forkOf = cut, options = composed.options)
        Calls.send(Request.Send(request)) { outcome ->
            when (outcome) {
                is Outcome.Failed -> {
                    awaiting = null
                    fork = cut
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
        back.isEnabled = false
        fork = null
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
            .withEndAction(::gone)
            .start()
        scrim.animate().alpha(0f).setDuration(COLLAPSE_MS).start()
    }

    private fun reveal(agent: String) {
        awaiting = null
        host.reveal(agent)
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
        composer.where(snapshot.sandboxes, snapshot.open) { picked ->
            val open = { Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = picked.id))) }
            if (picked.id == snapshot.open) open() else composer.letGo(open)
        }
    }

    private fun seen(snapshot: Snapshot) {
        if (snapshot.open != shownSandbox) {
            shownSandbox = snapshot.open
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

    // The sheet over the keyboard: lifted by what the keyboard covers above the navigation bar the sheet already pads.
    private fun lift(insets: WindowInsetsCompat) {
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
        lifter.translationY = -(ime - nav).coerceAtLeast(0).toFloat()
    }

    private companion object {
        /** The mock's `.sheet.compose`: 16 at the sides, 8 over the grabber, 26 under the row. */
        const val SIDE = 16
        const val TOP = 8
        const val FOOT = 26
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
        const val SETTLE_MS = 120L
        const val BACK_PEEK = 64f
        const val COLLAPSED_X = 0.92f
        const val COLLAPSED_Y = 0.25f
    }
}
