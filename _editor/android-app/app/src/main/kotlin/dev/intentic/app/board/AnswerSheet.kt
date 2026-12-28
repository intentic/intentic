package dev.intentic.app.board

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Rect
import android.os.Looper
import android.text.TextUtils
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import dev.intentic.app.R
import dev.intentic.app.conversation.AskCallbacks
import dev.intentic.app.conversation.AskCardView
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.SheetFrame
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox
import kotlin.math.abs

/** One thing the answer sheet walks: an ask of a waiting card, or the card itself while its asks are not read yet. */
data class SheetItem(val card: BoardCard, val ask: AskCard?) {
    val key: String get() = ask?.card?.requestId ?: "$CARD${card.id}"

    private companion object {
        const val CARD = "\u0000card:"
    }
}

/** What the answer sheet reads and reaches: the board. */
interface SheetHost {
    /** Every ask waiting on the board, in lane order, as it stands now. */
    fun items(): List<SheetItem>

    /** Whether an answer may be the value of a secret, which the first read of any ask says. */
    val secrets: Boolean

    /** Reads [card]'s asks ahead, so the sheet finds them in when it comes to them. */
    fun want(card: BoardCard)

    /** Sends [answer] to [item]'s ask now; [done] gets the core's message when it refused it, null once it took it. */
    fun answer(item: SheetItem, answer: CardAnswer, done: (failed: String?) -> Unit)

    /** The card's conversation, its deck on screen. */
    fun openChat(card: BoardCard)

    /** The agent's page [pageId], full screen. */
    fun openPage(card: BoardCard, pageId: String)

    /** The terminal an agent waits at with the ask [requestId]. */
    fun openTerminal(requestId: String)
}

/**
 * The answer sheet over the board (the approved mock's "Answer without opening the chat"): a head with the agent's
 * ring and title, its place among everything waiting ("1 of 4") and ‹ ›, over the ask whole as the conversation's deck
 * draws it ([AskCardView]: the question at the sheet's size, its choices as raised rows, Other with its field; a plan in
 * full with Keep planning and Approve), with Open chat at the foot's near edge. It walks every waiting ask on the board
 * in lane order: once one is answered the next slides in, and after the last it closes; ‹ ›, and a sideways swipe, move
 * without answering.
 *
 * Its window and the first ask's page are made ahead ([prepare]), after the board's first frame, so it opens in one
 * frame; the pages beside the one shown are made while the main thread is idle, and every motion is a translation.
 */
class AnswerSheet(private val activity: Activity, private val host: SheetHost) {
    private val ui = Ui(activity)
    private val context = activity
    private val dialog = Dialog(activity)
    private var prepared = false
    private var items: List<SheetItem> = emptyList()
    private var index = 0
    // Answered here: hidden while the board still names them.
    private val gone = HashSet<String>()
    private val built = HashMap<String, Built>()

    // The card whose question is to open on Other's field, until its ask is read and does.
    private var ownWordsOf: String? = null

    // An answer is on its way: its ask stays up until that is over, with what was typed, which a refusal hands back.
    private var going = false

    private class Built(val item: SheetItem, val view: ScrollView) {
        val card: AskCardView? get() = view.getChildAt(0) as? AskCardView
    }

    private val ring = RingView(activity).apply {
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(8) }
    }
    private val from = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    private val count = ui.text("", Ui.Type.META, R.color.muted).apply {
        fontFeatureSettings = "'tnum' 1"
        maxLines = 1
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val previous = arrow(R.drawable.ic_chevron_left, R.string.chat_chat_tabs_previous) { step(-1) }
    private val next = arrow(R.drawable.ic_chevron_right, R.string.ui_action_next) { step(1) }
    private val head = ui.row(ring, from, count, previous, next).apply {
        minimumHeight = ui.dp(48)
        isFocusable = true
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        // The arrows' 48dp targets reach to the sheet's edge; their glyphs sit inside its 16.
        setPadding(ui.dp(16), 0, ui.dp(4), 0)
    }
    private val pager = Pager()
    private val body = LowColumn(ui, writing = LowColumn.IN_A_FIELD) { head.visibility = if (it) View.GONE else View.VISIBLE }.apply {
        addView(ui.handle())
        addView(head)
        addView(pager, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        setPadding(0, 0, 0, ui.dp(14))
        clipChildren = false
        clipToPadding = false
    }

    init {
        dialog.setOnDismissListener {
            gone.clear()
            ownWordsOf = null
            pager.settleNow()
        }
    }

    val showing: Boolean get() = dialog.isShowing

    /** Its window, its face and the first ask's page made now, without showing it: the board does this when idle. */
    fun prepare() {
        if (!prepared) {
            prepared = true
            body.background = ui.sheetFace()
            ViewCompat.setAccessibilityPaneTitle(body, context.getString(R.string.chat_ask_dock_waiting_on_you))
            dialog.setContentView(SheetFrame(activity, 1f, shut = dialog::dismiss).apply { addView(body, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT)) })
            dialog.window?.let { window ->
                ui.sheetWindow(window, body)
                // Other's field: the keyboard pushes the sheet up rather than covering it.
                @Suppress("DEPRECATION")
                window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            }
        }
        host.items().firstOrNull()?.let(::viewOf)
    }

    /**
     * Opens on [card]'s first ask (the first waiting, when it waits on none), everything waiting on either side; with
     * [ownWords], on Other's field with the keyboard up.
     */
    fun show(card: BoardCard, ownWords: Boolean = false) {
        prepare()
        gone.clear()
        items = host.items()
        if (items.isEmpty()) return
        index = items.indexOfFirst { it.card.id == card.id }.coerceAtLeast(0)
        ownWordsOf = card.id.takeIf { ownWords }
        draw()
        keyboard(up = ownWords)
        dialog.showOverSandbox(activity)
    }

    /** The board moved, or a read came in, while the sheet shows: what waits now, the ask on screen kept on screen. */
    fun refresh() {
        if (!dialog.isShowing || pager.moving || going) return
        built.values.forEach { it.card?.keyed() }
        val at = items.getOrNull(index)
        val now = host.items().filter { it.key !in gone }
        if (now.isEmpty()) {
            dialog.dismiss()
            return
        }
        if (now == items) return
        items = now
        index = now.indexOfFirst { it.key == at?.key }.takeIf { it >= 0 }
            ?: now.indexOfFirst { it.card.id == at?.card?.id }.takeIf { it >= 0 }
            ?: index.coerceAtMost(now.size - 1)
        draw()
    }

    fun dismiss() = dialog.dismiss()

    // The window brings the keyboard with it, since a field focused before its window shows brings none.
    private fun keyboard(up: Boolean) {
        val state = if (up) WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE else WindowManager.LayoutParams.SOFT_INPUT_STATE_UNSPECIFIED
        @Suppress("DEPRECATION")
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or state)
    }

    // Shows the ask at [index]: the head says whose it is and where, the pager holds it with its neighbours, and those
    // not made yet are made once the main thread is idle.
    private fun draw() {
        built.keys.retainAll(items.mapTo(HashSet()) { it.key })
        built.values.forEach { it.card?.keyed() }
        val item = items[index]
        ring.show(item.card.ring, quiet = item.card.archived, children = 0)
        from.text = titleOf(item.card)
        val several = items.size > 1
        val place = context.getString(R.string.chat_picture_viewer_position, (index + 1).toString(), items.size.toString())
        for (view in listOf(count, previous, next)) view.visibility = if (several) View.VISIBLE else View.GONE
        if (several) count.text = place
        previous.isEnabled = index > 0
        previous.alpha = if (index > 0) 1f else DISABLED
        next.isEnabled = index < items.size - 1
        next.alpha = if (index < items.size - 1) 1f else DISABLED
        head.contentDescription = listOfNotNull(from.text, place.takeIf { several }).joinToString(", ")
        val page = viewOf(item)
        pager.hold(page, items.getOrNull(index - 1)?.let(::madeOf), items.getOrNull(index + 1)?.let(::madeOf))
        if (item.ask != null && item.card.id == ownWordsOf) {
            ownWordsOf = null
            built[item.key]?.card?.ownWords()
        }
        ahead()
    }

    // A card that only moved on the board keeps the page of its ask, with what was typed there.
    private fun madeOf(item: SheetItem): ScrollView? = built[item.key]?.takeIf { it.item == item || item.ask != null && it.item.ask == item.ask }?.view

    // The page for [item], made now if no idle moment made it yet.
    private fun viewOf(item: SheetItem): ScrollView {
        madeOf(item)?.let { return it }
        val view = page(item)
        built[item.key] = Built(item, view)
        return view
    }

    // Its neighbours' asks read and their pages made, each in an idle moment of its own, so a swipe finds them ready.
    private fun ahead() {
        listOfNotNull(items.getOrNull(index + 1), items.getOrNull(index - 1)).forEach { if (it.ask == null) host.want(it.card) }
        if (items.getOrNull(index)?.ask == null) host.want(items[index].card)
        val wanted = listOf(index + 1, index - 1)
        Looper.myQueue().addIdleHandler(object : android.os.MessageQueue.IdleHandler {
            override fun queueIdle(): Boolean {
                val at = wanted.firstOrNull { items.getOrNull(it)?.let { item -> madeOf(item) == null } == true } ?: return false
                viewOf(items[at])
                if (!pager.moving) pager.neighbours(items.getOrNull(index - 1)?.let(::madeOf), items.getOrNull(index + 1)?.let(::madeOf))
                return true
            }
        })
    }

    // One ask, whole, as the deck draws it, in a scroll of its own for a long plan; a card not read yet shows its words
    // and Open chat until its read comes in.
    private fun page(item: SheetItem): ScrollView {
        val content: View = item.ask?.let { ask -> AskCardView(ui, ask, callbacks(item)) } ?: ui.column(
            ui.text(item.card.ask?.title ?: titleOf(item.card), Ui.Type.QUESTION).apply { ViewCompat.setAccessibilityHeading(this, true) },
            // allow(app-buttons): the way out of the sheet, not a step it offers
            ui.row(ui.button(context.getString(R.string.agents_agent_status_open_chat), Ui.Tier.QUIET) { openChat(item.card) }.apply {
                translationX = -ui.px(8f)
            }),
        )
        return ScrollView(context).apply {
            isVerticalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            clipToPadding = false
            // A picked choice's plate reaches into the sides; the pager keeps the page to its own bounds.
            clipChildren = false
            addView(content)
            setPadding(ui.dp(16), ui.dp(4), ui.dp(16), 0)
            // The keyboard took of its height: the box being written in stays, and what stands just over it.
            addOnLayoutChangeListener { page, _, top, _, bottom, _, was, _, wasBottom ->
                val box = page.findFocus() as? EditText
                if (box != null && bottom - top < wasBottom - was) page.post { box.requestRectangleOnScreen(Rect(0, -ui.dp(48), box.width, box.height), true) }
            }
        }
    }

    private fun callbacks(item: SheetItem): AskCallbacks =
        object : AskCallbacks {
            override fun answer(answer: CardAnswer, done: (failed: String?) -> Unit) {
                going = true
                host.answer(item, answer) { failed ->
                    going = false
                    done(failed)
                    if (failed == null) answered(item.key)
                }
            }

            override fun openPage(pageId: String) = host.openPage(item.card, pageId)

            override fun openOnWeb() = openChat(item.card)

            override fun openTerminal(requestId: String) = host.openTerminal(requestId)

            override val sheet: Boolean get() = true

            override val openChat: (() -> Unit) = { openChat(item.card) }

            override val secretsOf: String? get() = item.card.id.takeIf { host.secrets }
        }

    private fun openChat(card: BoardCard) {
        dialog.dismiss()
        host.openChat(card)
    }

    // The ask answered leaves to the left and the next comes in behind it; after the last, the sheet closes.
    private fun answered(key: String) {
        val at = items.indexOfFirst { it.key == key }
        if (at < 0) return
        gone.add(key)
        if (at == items.size - 1 || items.size == 1) {
            dialog.dismiss()
            return
        }
        if (at != index) {
            items = items.filter { it.key !in gone }
            index = index.coerceAtMost(items.size - 1)
            draw()
            return
        }
        pager.leave(viewOf(items[at + 1])) {
            items = items.filter { it.key !in gone }
            index = at.coerceAtMost(items.size - 1)
            refreshOrDraw()
        }
    }

    // After a slide: what waits now, if the board has moved meanwhile; else the walk as it was, one shorter.
    private fun refreshOrDraw() {
        val before = items
        refresh()
        if (items === before) draw()
    }

    private fun step(by: Int) {
        val to = index + by
        if (to !in items.indices || pager.moving) return
        pager.hold(viewOf(items[index]), items.getOrNull(index - 1)?.let(::viewOf), items.getOrNull(index + 1)?.let(::viewOf))
        pager.go(by)
    }

    // The pager settled [by] places on.
    private fun moved(by: Int) {
        index = (index + by).coerceIn(0, items.size - 1)
        draw()
    }

    private fun arrow(icon: Int, label: Int, onClick: () -> Unit): ImageView =
        ImageView(context).apply {
            setImageDrawable(ui.icon(icon, R.color.muted))
            contentDescription = context.getString(label)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(ui.dp(12), ui.dp(15), ui.dp(12), ui.dp(15))
            background = ui.ripple()
            layoutParams = LinearLayout.LayoutParams(ui.dp(42), ui.dp(48))
            setOnClickListener { onClick() }
        }

    private fun titleOf(card: BoardCard): String =
        card.title?.takeIf { it.isNotBlank() } ?: context.getString(AppState.snapshot.words.untitledAgent)

    /**
     * The pages side by side: the one shown, and its neighbours a width to either side, moved by translation only. As
     * tall as the page shown (a taller one scrolls), so a swipe lays nothing out until it settles.
     */
    private inner class Pager : FrameLayout(context) {
        private var current: View? = null
        private var before: View? = null
        private var after: View? = null
        private var offset = 0f
        private var downX = 0f
        private var downY = 0f
        private var dragging = false
        private var velocity: VelocityTracker? = null
        private var settling: ValueAnimator? = null
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private val fling = ViewConfiguration.get(context).scaledMinimumFlingVelocity * FLING

        val moving: Boolean get() = dragging || settling != null

        init {
            clipChildren = true
        }

        fun hold(shown: View, before: View?, after: View?) {
            settling?.cancel()
            settling = null
            offset = 0f
            current = shown
            this.before = before
            this.after = after
            attach()
        }

        fun neighbours(before: View?, after: View?) {
            if (moving) return
            this.before = before
            this.after = after
            attach()
        }

        fun settleNow() {
            settling?.cancel()
            settling = null
            release()
            offset = 0f
            place()
        }

        private fun attach() {
            val wanted = listOfNotNull(current, before, after)
            for (child in (0 until childCount).map(::getChildAt)) if (child !in wanted) removeView(child)
            for (view in wanted) {
                if (view.parent !== this) {
                    (view.parent as? ViewGroup)?.removeView(view)
                    addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
                }
                // Only the page shown is heard and pressed; its neighbours wait off to either side.
                view.importantForAccessibility = if (view === current) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            }
            place()
        }

        private fun place() {
            val span = width.toFloat()
            current?.translationX = offset
            before?.translationX = offset - span
            after?.translationX = offset + span
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            val cap = minOf(context.resources.displayMetrics.heightPixels * SHARE, if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED) Float.MAX_VALUE else MeasureSpec.getSize(heightMeasureSpec).toFloat())
            val childWidth = MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY)
            val childHeight = MeasureSpec.makeMeasureSpec(cap.toInt(), MeasureSpec.AT_MOST)
            for (at in 0 until childCount) getChildAt(at).measure(childWidth, childHeight)
            setMeasuredDimension(width, current?.measuredHeight ?: 0)
        }

        // The next ask waits beside this one, and on a phone held sideways the sheet goes on there, under the system's bar:
        // nothing of it is drawn past this pager's own sides.
        override fun onSizeChanged(width: Int, height: Int, before: Int, tall: Int) {
            super.onSizeChanged(width, height, before, tall)
            clipBounds = Rect(0, -height, width, 2 * height)
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            for (at in 0 until childCount) {
                val child = getChildAt(at)
                child.layout(0, 0, child.measuredWidth, child.measuredHeight)
            }
            place()
        }

        override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> down(event)
                MotionEvent.ACTION_MOVE -> return begin(event)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> release()
            }
            return false
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    down(event)
                    return items.size > 1
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!dragging) {
                        begin(event)
                        return true
                    }
                    track(event)
                    val dx = event.x - downX
                    // Past the first or the last ask it gives, a third as far.
                    offset = if ((dx > 0 && before == null) || (dx < 0 && after == null)) dx / 3 else dx
                    place()
                }
                MotionEvent.ACTION_UP -> {
                    if (!dragging) return true.also { release() }
                    track(event)
                    val speed = velocity?.run {
                        computeCurrentVelocity(1000)
                        xVelocity
                    } ?: 0f
                    val by = when {
                        after != null && (offset < -width * TURN || speed < -fling) -> 1
                        before != null && (offset > width * TURN || speed > fling) -> -1
                        else -> 0
                    }
                    release()
                    settle(by)
                }
                MotionEvent.ACTION_CANCEL -> {
                    val was = dragging
                    release()
                    if (was) settle(0)
                }
            }
            return true
        }

        private fun down(event: MotionEvent) {
            downX = event.x
            downY = event.y
            dragging = false
            track(event, reset = true)
        }

        // A drag mostly sideways past the touch slop turns the pages: from here the pager's, not a page's.
        private fun begin(event: MotionEvent): Boolean {
            track(event)
            val dx = event.x - downX
            val dy = event.y - downY
            if (items.size < 2 || abs(dx) <= slop || abs(dx) <= abs(dy) * 1.2f) return false
            dragging = true
            settling?.cancel()
            settling = null
            downX = event.x - offset
            parent.requestDisallowInterceptTouchEvent(true)
            val wantBefore = items.getOrNull(index - 1)?.let(::viewOf)
            val wantAfter = items.getOrNull(index + 1)?.let(::viewOf)
            if (wantBefore !== before || wantAfter !== after) {
                before = wantBefore
                after = wantAfter
                attach()
            }
            return true
        }

        private fun track(event: MotionEvent, reset: Boolean = false) {
            if (reset) {
                velocity?.recycle()
                velocity = VelocityTracker.obtain()
            }
            velocity?.addMovement(event)
        }

        private fun release() {
            dragging = false
            velocity?.recycle()
            velocity = null
        }

        fun go(by: Int) = settle(by)

        /** The page shown leaves to the left with [incoming] coming in from the right, then [done]. */
        fun leave(incoming: View, done: () -> Unit) {
            hold(current ?: return done(), null, incoming)
            animate(-width.toFloat(), done)
        }

        private fun settle(by: Int) {
            animate(-by * width.toFloat()) { if (by != 0) moved(by) }
        }

        private fun animate(to: Float, end: () -> Unit) {
            settling?.cancel()
            settling = ValueAnimator.ofFloat(offset, to).apply {
                duration = SLIDE_MS
                interpolator = DecelerateInterpolator()
                addUpdateListener {
                    offset = it.animatedValue as Float
                    place()
                }
                addListener(object : AnimatorListenerAdapter() {
                    private var cancelled = false

                    override fun onAnimationCancel(animation: Animator) {
                        cancelled = true
                    }

                    override fun onAnimationEnd(animation: Animator) {
                        if (cancelled) return
                        settling = null
                        end()
                    }
                })
                start()
            }
        }
    }

    private companion object {
        /** The most of the screen a page takes before it scrolls. */
        const val SHARE = 0.62f
        /** How far across a page is dragged before letting go turns to its neighbour. */
        const val TURN = 0.3f
        /** A fling this many times the platform's least turns the page however short the drag. */
        const val FLING = 4
        const val SLIDE_MS = 220L
        const val DISABLED = 0.38f
    }
}
