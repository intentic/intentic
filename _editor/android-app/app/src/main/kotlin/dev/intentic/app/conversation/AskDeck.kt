package dev.intentic.app.conversation

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.os.Looper
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import dev.intentic.app.R
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.AskElsewhere
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.LeftAnswer
import dev.intentic.app.core.LeftKind
import dev.intentic.app.core.LeftOver
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Ui
import kotlin.math.abs

/**
 * One thing the deck holds: a card the turn waits on, what the last reply left for the person, an ask that stands elsewhere
 * (a need of this chat, a child's or another chat's card), or the conversation's work, ready to land. What [waits] on the
 * person comes before what does not, and opens a folded deck. [asks]: how many things it is of all the person is asked for,
 * which the deck counts as one list.
 */
sealed class DeckItem(val key: String, val waits: Boolean, val asks: Int) {
    /** [secrets]: its answer may be the value of a secret. */
    data class Ask(val ask: AskCard, val secrets: Boolean) : DeckItem(ask.card.requestId, waits = true, asks = 1)

    data class Left(val left: LeftOver, val secrets: Boolean) :
        DeckItem(leftOf(left.run), waits = left.items.any { it.kind != LeftKind.Offer }, asks = left.items.count { it.kind != LeftKind.Offer })

    /** The turn goes on without its answer, so it is asked for and holds nothing up; one asked further up this chat waits as any card. */
    data class Elsewhere(val ask: AskElsewhere) : DeckItem("\u0000at/${ask.agent}/${ask.need.orEmpty()}", waits = ask.above == true, asks = 1)

    /** [separate]: a person told the work to stay in its own copy, so the row says that and lights no press ([words]: the sandbox's). */
    data class Land(val files: Int?, val added: Int, val removed: Int, val separate: Boolean, val words: Vocabulary, val by: Lands = Lands.HERE) :
        DeckItem(LAND, waits = false, asks = 0) {
        val title: Int get() = if (separate) R.string.agents_agent_status_kept_separate else words.readyToLand
        val ink: Int get() = if (separate) R.color.muted else R.color.success
    }

    /** Who lands it: the reader; or somebody who may, whom the reader can ask, or has asked. */
    enum class Lands { HERE, ASKS, ASKED }

    companion object {
        const val LAND = "\u0000land"

        /** The key of what the reply of [run] left. */
        fun leftOf(run: String) = "\u0000left/$run"

        /**
         * What the deck holds, in its order: what the turn is parked on, since nothing goes on without it, that asked above the
         * rows held here among it; what the last reply asked, which the next message answers; what the agent went on without;
         * then the work to land, and offers nobody has to answer.
         */
        fun inOrder(cards: List<Ask>, left: Left?, elsewhere: List<Elsewhere>, land: Land?): List<DeckItem> {
            // Its rows may have come since the facts were read.
            val (above, others) = elsewhere.filter { it.ask.above != true || cards.none { card -> card.key == it.ask.need } }.partition { it.waits }
            return above + cards + listOfNotNull(left?.takeIf { it.waits }) + others + listOfNotNull(land, left?.takeIf { !it.waits })
        }

        /**
         * The place of the item at [index] among everything asked of the person, and how many that is: "2/3", a reply's two
         * questions as two. Null where the item is none of them, or is all there is.
         */
        fun place(items: List<DeckItem>, index: Int): Pair<Int, Int>? {
            val total = items.sumOf { it.asks }
            return if (items[index].asks == 0 || total < 2) null else items.take(index).sumOf { it.asks } + 1 to total
        }
    }
}

/** What the deck's land row and its cards reach. */
interface DeckHost : CardActions {
    /** Answers what the last reply left; [done] gets the core's message when it refused, else whether a message went. */
    fun answerLeft(answers: List<LeftAnswer>, done: (failed: String?, sent: Boolean) -> Unit)

    /** When a message sent now goes instead, its allowance spent until then; null where it goes now. */
    fun waitsUntil(): String?

    fun notes(): String

    fun clearNotes()

    /** Scrolls the transcript to the row the card was asked in. */
    fun showInChat(index: Int)

    fun land()

    /** Asks somebody who may land the work to. */
    fun requestLand()

    /** The conversation's Changes, where its work is reviewed. */
    fun review()

    /** The deck came to [ask], the card the composer's words answer; null with none waiting, or on the work to land. */
    fun onTop(ask: AskCard?)

    /** Puts the caret in the composer, for an answer in the reader's own words. */
    fun writeAnswer()

    /** Sends what is written in the composer with the answers held for it ([LeftDrafts]); false with nothing there to send. */
    fun sendBox(): Boolean

    /** Whether the reader is the sandbox's owner, whose money a payment takes. */
    val owns: Boolean

    /** The conversation the deck is over, for which an answer given as a secret is stored. */
    val agent: String

    /** Where [ask] is answered: the need's own card, or the conversation that waits. */
    fun openAsk(ask: AskElsewhere)
}

/**
 * Everything waiting on the person, one card at a time (the approved mock's `.deck`): a head with the card's kind, its
 * place ("1/3") and ‹ ›, over the card whole ([AskCardView]); a sideways swipe moves between cards, and answering one
 * slides the next in. Work ready to land is one of its cards, drawn as the mock's land row, as is an ask answered elsewhere;
 * alone, either is that row only. A press on the head folds the deck to it and opens it again; what holds nothing up (such
 * asks, and offers nobody has to answer) comes folded.
 *
 * The cards beside the one shown are built ahead, while the main thread is idle, and every motion is a translation.
 */
@SuppressLint("ViewConstructor")
class AskDeck(private val ui: Ui, private val host: DeckHost) : LinearLayout(ui.context) {
    private val context = ui.context
    private var items: List<DeckItem> = emptyList()
    private var index = 0
    private var folded = false
    private var low = false
    private var seen = HashSet<String>()
    // Answered here and taken by the core: hidden while the next read of the cards still names them.
    private val gone = HashSet<String>()
    private var shownGone: Set<String> = emptySet()
    private val built = HashMap<String, Built>()
    private var latest: List<DeckItem> = emptyList()

    // The card gone to by hand, of those that do not wait; otherwise one that waits comes before it.
    private var chosen: String? = null
    private var top: AskCard? = null

    private class Built(val item: DeckItem, val view: View, val card: AskCardView? = null) {
        fun low(on: Boolean) = (view as? AskRow)?.low(on)
    }

    private val glyph = ImageView(context).apply {
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(15), ui.dp(15)).apply { marginEnd = ui.dp(7) }
    }
    private val kind = ui.text("", Ui.Type.META, R.color.muted).apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    }
    private val count = ui.text("", Ui.Type.META, R.color.muted).apply {
        fontFeatureSettings = "'tnum' 1"
        maxLines = 1
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(8) }
    }
    private val previous = arrow(R.drawable.ic_chevron_left, R.string.chat_chat_tabs_previous) { step(-1) }
    private val next = arrow(R.drawable.ic_chevron_right, R.string.ui_action_next) { step(1) }
    private val chevron = ImageView(context).apply {
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LayoutParams(ui.dp(12), ui.dp(12)).apply {
            marginStart = ui.dp(8)
            marginEnd = ui.dp(12)
        }
    }
    private val head = ui.row(glyph, kind, count, previous, next, chevron).apply {
        minimumHeight = ui.dp(48)
        setPadding(ui.dp(14), 0, ui.dp(3), 0)
        background = ui.press(null, Ui.ASK_RADIUS)
        isClickable = true
        isFocusable = true
        setOnClickListener { fold(!folded) }
    }
    private val pager = Pager()
    private var warm = true

    init {
        orientation = VERTICAL
        background = ui.askFace()
        addView(head, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(pager, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        visibility = View.GONE
        ViewCompat.setAccessibilityPaneTitle(this, context.getString(R.string.chat_ask_dock_waiting_on_you))
    }

    /** What waits, oldest first, the land last. A card the reader is on stays on screen while others come and go. */
    fun items(list: List<DeckItem>) {
        latest = list
        // An answered card stays hidden until a read of the cards stops naming it.
        gone.retainAll(list.mapTo(HashSet()) { it.key })
        val shown = list.filter { it.key !in gone }
        val keys = shown.map { it.key }
        // A card the reader has not seen opens the deck again: it is the next step there is. Offers alone are no step.
        val new = shown.filter { it.key !in seen }
        if (new.any { it.waits || it.toLand }) folded = false else if (new.isNotEmpty() && new.size == shown.size) folded = true
        seen = keys.toHashSet()
        if (shown == items && gone == shownGone) return
        shownGone = gone.toSet()
        // The session's facts come before its cards, so the work to land is often dealt alone first: the cards the turn
        // waits on still open the deck, unless the reader went to the land row.
        val at = items.getOrNull(index)?.key?.takeIf { items[index].waits || it == chosen }
        items = shown
        index = when {
            at != null && at in keys -> keys.indexOf(at)
            at == null -> 0
            else -> index.coerceAtMost(shown.size - 1).coerceAtLeast(0).let { if (it > 0 && !shown[it].waits) it - 1 else it }
        }
        draw()
    }

    /** No height for its head, and little for its card: what is being answered, over the box it is answered in. */
    fun low(on: Boolean) {
        if (on == low) return
        low = on
        built.values.forEach { it.low(on) }
        if (items.isNotEmpty()) draw()
    }

    /** From a card's stub in the transcript: opens the deck on it. */
    fun show(requestId: String) {
        val at = items.indexOfFirst { it.key == requestId }
        if (at < 0) return
        index = at
        folded = false
        draw()
    }

    /** Folds the deck to its head, as asking to see where a card was made asks for the transcript. */
    fun fold(fold: Boolean = true) {
        if (folded == fold) return
        folded = fold
        draw()
    }

    /** The card [requestId] was answered in the composer's words: it goes as one answered here does. */
    fun took(requestId: String) = answered(requestId)

    /** What is picked so far on the card [requestId], a question's. */
    fun picked(requestId: String) = built[requestId]?.card?.picked?.invoke()

    /** The composer's words changed: a plan's Approve says whether they go with it. */
    fun noted() = built.values.forEach { it.card?.noted() }

    // Shows the card at [index]: the head says it, the pager holds it with its neighbours, and those not yet made are
    // made once the main thread is idle.
    private fun draw() {
        built.keys.retainAll(items.mapTo(HashSet()) { it.key })
        // Only words to answer keep their room, or a field being typed in: the rest waits for more.
        visibility = if (items.isEmpty() || low && !items[index].answered() && !hasFocus()) View.GONE else View.VISIBLE
        val now = (items.getOrNull(index) as? DeckItem.Ask)?.ask
        if (now != top) {
            top = now
            host.onTop(now)
        }
        if (items.isEmpty()) return
        face(items[index].asks > 0 || items[index].toLand)
        val alone = isRow(items.singleOrNull())
        head.visibility = if (alone || low) View.GONE else View.VISIBLE
        pager.visibility = if (folded && !alone && !low) View.GONE else View.VISIBLE
        built.values.forEach { (it.view as? LineRow)?.titled = alone }
        say()
        pager.hold(viewAt(index), items.getOrNull(index - 1)?.let { built[it.key]?.view }, items.getOrNull(index + 1)?.let { built[it.key]?.view })
        ahead()
    }

    private fun isRow(item: DeckItem?): Boolean = item is DeckItem.Land || item is DeckItem.Elsewhere

    // The warm fill is for what waits on the reader; offers lie on the strips' quiet one.
    private fun face(warm: Boolean) {
        if (warm == this.warm) return
        this.warm = warm
        background = if (warm) ui.askFace() else ui.surface(R.color.line_subtle, radius = Ui.ASK_RADIUS.toInt())
    }

    // Work whose land is the next step, as that of work kept separate is not.
    private val DeckItem.toLand: Boolean get() = this is DeckItem.Land && !separate && by != DeckItem.Lands.ASKED

    // Words an answer typed in the composer belongs under.
    private fun DeckItem.answered(): Boolean = this is DeckItem.Ask || this is DeckItem.Left && waits && left.items.size == 1

    // The head: the shown card's kind (its words too while the deck is folded), its place among them, and ‹ ›.
    private fun say() {
        val item = items[index]
        val word = when (item) {
            is DeckItem.Ask -> AskCardView.kindWord(context, item.ask.card.kind)
            is DeckItem.Land -> context.getString(item.title)
            is DeckItem.Elsewhere -> context.getString(R.string.agents_agent_status_needs_you)
            is DeckItem.Left -> when {
                !item.waits -> context.getString(R.string.chat_chat_left_open_could_also)
                item.asks() -> AskCardView.kindWord(context, CardRowKind.Question)
                else -> context.getString(R.string.agents_agent_status_needs_you)
            }
        }
        glyph.setImageDrawable(
            when (item) {
                is DeckItem.Ask -> ui.icon(AskCardView.kindGlyph(item.ask.card.kind), R.color.accent)
                is DeckItem.Land -> ui.icon(R.drawable.glyph_git_branch, item.ink)
                is DeckItem.Elsewhere -> ui.icon(R.drawable.glyph_bell, R.color.accent)
                is DeckItem.Left -> when {
                    !item.waits -> ui.icon(R.drawable.glyph_list_check, R.color.muted)
                    item.asks() -> ui.icon(AskCardView.kindGlyph(CardRowKind.Question), R.color.accent)
                    else -> ui.icon(R.drawable.glyph_bell, R.color.accent)
                }
            },
        )
        val line = SpannableStringBuilder(word)
        val said = when (item) {
            is DeckItem.Ask -> item.ask.label
            is DeckItem.Left -> LeftOverView.plain(item.left.items.first())
            is DeckItem.Elsewhere -> item.ask.title
            is DeckItem.Land -> null
        }
        if (folded && said != null) {
            line.append("  ")
            val start = line.length
            line.append(said)
            line.setSpan(ForegroundColorSpan(ui.color(R.color.content)), start, line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        if (kind.text.toString() != line.toString()) kind.text = line
        val several = items.size > 1
        // Of what is asked, its place in all of it; of offers, how many more there are than the one a folded head names. A card
        // open alone has every row of its own in sight.
        val at = DeckItem.place(items, index)?.takeIf { several || folded }
        val more = (item as? DeckItem.Left)?.let { it.left.items.size - 1 }?.takeIf { !item.waits && folded && it > 0 }
        val place = at?.let { (one, all) -> "$one/$all" } ?: more?.let { "+$it" }.orEmpty()
        val spoken = at?.let { (one, all) -> context.getString(R.string.chat_picture_viewer_position, one.toString(), all.toString()) } ?: place
        count.visibility = if (place.isEmpty()) View.GONE else View.VISIBLE
        previous.visibility = if (several) View.VISIBLE else View.GONE
        next.visibility = previous.visibility
        chevron.visibility = if (several) View.GONE else View.VISIBLE
        chevron.setImageDrawable(ui.icon(if (folded) R.drawable.glyph_chevron_up else R.drawable.glyph_chevron_down, R.color.subtle))
        if (count.text.toString() != place) count.text = place
        previous.isEnabled = index > 0
        previous.alpha = if (index > 0) 1f else DISABLED
        next.isEnabled = index < items.size - 1
        next.alpha = if (index < items.size - 1) 1f else DISABLED
        head.contentDescription = listOf(line, spoken).filter(CharSequence::isNotEmpty).joinToString(", ")
        ViewCompat.replaceAccessibilityAction(head, AccessibilityActionCompat.ACTION_CLICK, context.getString(if (folded) R.string.chat_ask_dock_unfold else R.string.chat_ask_dock_fold), null)
    }

    // The card at [at], made now if no idle moment made it yet.
    private fun viewAt(at: Int): View {
        val item = items[at]
        built[item.key]?.takeIf { it.item == item }?.let { return it.view }
        return make(item).also { built[item.key] = it }.view
    }

    // Its neighbours, then the rest, each in an idle moment of its own, so a swipe finds the next card made.
    private fun ahead() {
        val wanted = (listOf(index + 1, index - 1) + items.indices).distinct().filter { it in items.indices && it != index }
        val queue = Looper.myQueue()
        queue.addIdleHandler(object : android.os.MessageQueue.IdleHandler {
            override fun queueIdle(): Boolean {
                val at = wanted.firstOrNull { items.getOrNull(it)?.let { item -> built[item.key]?.item != item } == true } ?: return false
                viewAt(at)
                if (at == index - 1 || at == index + 1) pager.neighbours(items.getOrNull(index - 1)?.let { built[it.key]?.view }, items.getOrNull(index + 1)?.let { built[it.key]?.view })
                return true
            }
        })
    }

    private fun make(item: DeckItem): Built =
        when (item) {
            is DeckItem.Ask -> AskCardView(ui, item.ask, callbacks(item)).let { Built(item, AskRow(it, it.foot, beside = it::beside), it) }
            is DeckItem.Left -> LeftOverView(ui, item.left, item.secrets, callbacks(item)).let { Built(item, AskRow(it, it.foot, spared = true)) }
            is DeckItem.Elsewhere -> Built(item, elsewhere(item.ask))
            is DeckItem.Land -> Built(item, land(item))
        }.also {
            it.low(low)
            (it.view as? LineRow)?.titled = items.size == 1
        }

    /**
     * A card scrolls over its answers, which stay in reach however long it is; it fades at an edge with more past it. With
     * the height of a line or two ([low]), or on a phone on its side ([wide]), its answers stand beside its words, which keep
     * the whole of that height; [spared] answers leave theirs to the words when low.
     */
    private inner class AskRow(card: View, private val foot: View, private val spared: Boolean = false, private val beside: (Boolean) -> Unit = {}) : LinearLayout(context) {
        private var low = false
        private var wide = false

        private val words = ScrollView(context).apply {
            isVerticalScrollBarEnabled = false
            isVerticalFadingEdgeEnabled = true
            setFadingEdgeLength(ui.dp(28))
            overScrollMode = View.OVER_SCROLL_NEVER
            clipToPadding = false
            clipChildren = false
            addView(card)
        }

        init {
            addView(words)
            addView(foot)
            foot.setPadding(ui.dp(14), 0, ui.dp(12), ui.dp(4))
            stand(beside = false)
        }

        fun low(on: Boolean) {
            low = on
            // Words written in the card itself are sent from its foot, not from the composer under it.
            if (spared) foot.visibility = if (on && !words.hasFocus()) GONE else VISIBLE
            turn()
        }

        fun wide(on: Boolean) {
            wide = on
            turn()
        }

        private fun turn() {
            if ((low || wide) != (orientation == HORIZONTAL)) stand(low || wide)
        }

        private fun stand(beside: Boolean) {
            orientation = if (beside) HORIZONTAL else VERTICAL
            words.layoutParams = if (beside) LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f) else LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f)
            foot.layoutParams = LayoutParams(if (beside) LayoutParams.WRAP_CONTENT else LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
            this.beside(beside)
            // Under the deck's head its words need no room above them; alone, they stand off the card's edge.
            words.setPadding(ui.dp(14), if (low) ui.dp(8) else 0, ui.dp(12), if (beside) ui.dp(10) else 0)
        }

        // Words that scroll are cut at their edges, for the answers are under them; shown whole, a picked choice throws its
        // drop past them.
        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            super.onLayout(changed, left, top, right, bottom)
            clipChildren = words.canScrollVertically(1) || words.canScrollVertically(-1)
        }
    }

    // The deck's answers are the screen's, and one the core took slides the next card in.
    private fun callbacks(item: DeckItem.Ask): AskCallbacks =
        object : AskCallbacks {
            override fun answer(answer: CardAnswer, done: (failed: String?) -> Unit) =
                host.answer(answer) { failed ->
                    done(failed)
                    if (failed == null) answered(item.key)
                }

            override fun openPage(pageId: String) = host.openPage(pageId)

            override fun openOnWeb() = host.openOnWeb()

            override fun openWeb(route: String) = host.openWeb(route)

            override val owns: Boolean get() = host.owns

            override fun openTerminal(requestId: String) = host.openTerminal(requestId)

            override fun notes(): String = host.notes()

            override fun clearNotes() = host.clearNotes()

            override val pinsAnswers = true

            override val ownWords: (() -> Unit) = { host.writeAnswer() }

            override val secretsOf: String? = host.agent.takeIf { item.secrets }

            override val showInChat: ((AskCard) -> Unit) = { shown -> host.showInChat(shown.index.toInt()) }
        }

    // What a reply left, answered whole, leaves as a card does; answered in part, its next facts say what is left of it.
    private fun callbacks(item: DeckItem.Left): LeftCallbacks =
        object : LeftCallbacks {
            override fun answer(answers: List<LeftAnswer>, done: (failed: String?) -> Unit) =
                host.answerLeft(answers) { failed, sent ->
                    done(failed)
                    if (failed == null && (sent || answers.size == item.left.items.size)) answered(item.key)
                }

            override fun writeAnswer() = host.writeAnswer()

            override fun sendBox(): Boolean = host.sendBox()

            override fun waitsUntil() = host.waitsUntil()
        }

    // The card answered leaves sideways and the next one comes in behind it (the one before, from the other side, when
    // it was the last); with none left the deck goes.
    private fun answered(key: String) {
        val at = items.indexOfFirst { it.key == key }
        if (at < 0) return
        gone.add(key)
        val rest = items.filterIndexed { i, _ -> i != at }
        if (rest.isEmpty() || at != index) {
            items(latest)
            return
        }
        // Another card that waits comes before the work to land.
        val forward = at < items.size - 1 && (at == 0 || items[at + 1].waits)
        if (forward) viewAt(at + 1) else viewAt(at - 1)
        pager.leave(forward) { items(latest) }
    }

    private fun step(by: Int) {
        val to = index + by
        if (to !in items.indices || pager.moving) return
        viewAt(to)
        pager.hold(viewAt(index), items.getOrNull(index - 1)?.let { built[it.key]?.view }, items.getOrNull(index + 1)?.let { built[it.key]?.view })
        pager.go(by)
    }

    // The pager settled on the card [by] places on: the head says it and its new neighbours are attached.
    private fun moved(by: Int) {
        index = (index + by).coerceIn(0, items.size - 1)
        chosen = items[index].takeIf { !it.waits }?.key
        draw()
    }

    private fun arrow(icon: Int, label: Int, onClick: () -> Unit): ImageView =
        ImageView(context).apply {
            setImageDrawable(ui.icon(icon, R.color.muted))
            contentDescription = context.getString(label)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(ui.dp(13), ui.dp(16), ui.dp(13), ui.dp(16))
            background = ui.ripple()
            layoutParams = LayoutParams(ui.dp(42), ui.dp(48))
            setOnClickListener { onClick() }
        }

    /**
     * One line of words and its presses. Among other cards the deck's head says what it is, so the row drops its own [mark]
     * and [title] ([titled] false).
     */
    private inner class LineRow(@DrawableRes mark: Int, @ColorRes tint: Int, private val title: View?, words: View, presses: List<View>) : FrameLayout(context) {
        private val mark = ImageView(context).apply {
            setImageDrawable(ui.icon(mark, tint))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(ui.dp(16), ui.dp(16)).apply { marginEnd = ui.dp(10) }
        }

        var titled: Boolean = true
            set(value) {
                if (field == value) return
                field = value
                mark.visibility = if (value) View.VISIBLE else View.GONE
                title?.visibility = mark.visibility
                setPadding(ui.dp(14), if (value) ui.dp(4) else 0, ui.dp(10), ui.dp(4))
            }

        init {
            val said = ui.column(*listOfNotNull(title, words).toTypedArray()).apply {
                isFocusable = true
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            }
            addView(AnswerFoot(ui, ui.row(this.mark, said), presses))
            setPadding(ui.dp(14), ui.dp(4), ui.dp(10), ui.dp(4))
        }
    }

    // The mock's land row: the branch glyph, "Ready to land" over what it changed (`+64 −12 · 7 files`), Review and Land now;
    // or "Kept separate", both its presses alike (`ChatLandStrip.vue`). A reader who may not land it asks for that instead.
    private fun land(item: DeckItem.Land): LineRow {
        val review = ui.button(context.getString(item.words.review), Ui.Tier.BORING) { host.review() }
        if (item.by != DeckItem.Lands.HERE) {
            val request = ui.button(context.getString(item.words.requestLand), Ui.Tier.BORING) { host.requestLand() }
            return landRow(item, listOfNotNull(review, request.takeIf { item.by == DeckItem.Lands.ASKS }))
        }
        val lit = if (item.separate) Ui.Tier.BORING else Ui.Tier.ACCENT
        val land = ui.button(context.getString(item.words.land), lit) { host.land() }.apply {
            val ink = if (item.separate) R.color.button_boring_content else R.color.button_accent_content
            setCompoundDrawablesRelative(ui.icon(R.drawable.ic_check, ink).apply { setBounds(0, 0, ui.dp(14), ui.dp(14)) }, null, null, null)
            compoundDrawablePadding = ui.dp(6)
        }
        return landRow(item, listOf(review, land))
    }

    private fun landRow(item: DeckItem.Land, presses: List<View>) = LineRow(
        R.drawable.glyph_git_branch,
        item.ink,
        ui.text(context.getString(item.title), Ui.Type.ITEM),
        ui.text(stats(item), Ui.Type.META, R.color.muted).apply { fontFeatureSettings = "'tnum' 1" },
        presses,
    )

    // What it asks, and the way to where it is answered: a need on its own card, another chat's in that chat.
    private fun elsewhere(ask: AskElsewhere): LineRow {
        val open = ui.button(context.getString(if (ask.need == null) R.string.agents_agent_status_open_chat else R.string.ui_action_answer), Ui.Tier.BORING) { host.openAsk(ask) }
        val words = ui.text(ask.title ?: context.getString(R.string.agents_agent_status_needs_you), Ui.Type.ITEM).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        return LineRow(R.drawable.glyph_bell, R.color.accent, null, words, listOf(open))
    }

    // "+64 −12 · 7 files", each count in its tone.
    private fun stats(item: DeckItem.Land): CharSequence {
        val line = SpannableStringBuilder()
        fun tone(text: String, ink: Int) {
            val start = line.length
            line.append(text)
            line.setSpan(ForegroundColorSpan(ui.color(ink)), start, line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        tone("+${item.added}", R.color.success)
        line.append(" ")
        tone("−${item.removed}", R.color.danger)
        item.files?.let { files -> line.append(" · ").append(context.resources.getQuantityString(R.plurals.chat_chat_land_strip_files, files, files.toString())) }
        if (item.by == DeckItem.Lands.ASKED) line.append(" · ").append(context.getString(item.words.landRequested))
        return line
    }

    /**
     * The cards side by side: the one shown, and its neighbours a width to either side, moved by translation only. As
     * tall as the card shown (at most [SHARE] of the room the screen has, less with the keyboard up; a taller card
     * scrolls), so a swipe lays nothing out until it settles.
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

        /** Shows [shown] with [before] and [after] beside it, attached now; nothing moves. */
        fun hold(shown: View, before: View?, after: View?) {
            settling?.cancel()
            settling = null
            offset = 0f
            current = shown
            this.before = before
            this.after = after
            attach()
        }

        /** The neighbours, once an idle moment made them. */
        fun neighbours(before: View?, after: View?) {
            if (moving) return
            this.before = before
            this.after = after
            attach()
        }

        private fun attach() {
            val wanted = listOfNotNull(current, before, after)
            for (child in (0 until childCount).map(::getChildAt)) if (child !in wanted) removeView(child)
            for (view in wanted) {
                if (view.parent !== this) {
                    (view.parent as? ViewGroup)?.removeView(view)
                    addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
                }
                // Only the card shown is heard and pressed; its neighbours wait off to either side.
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
            val room = MeasureSpec.getSize(heightMeasureSpec).takeIf { MeasureSpec.getMode(heightMeasureSpec) != MeasureSpec.UNSPECIFIED && it > 0 }
            val free = room ?: resources.displayMetrics.heightPixels
            val cap = if (low) free * LOW_SHARE else minOf(free * SHARE, (free - ui.dp(KEPT)).toFloat()).coerceAtLeast(ui.dp(LEAST).toFloat())
            val wide = free < ui.dp(SHORT) && width >= ui.dp(WIDE)
            val childWidth = MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY)
            val childHeight = MeasureSpec.makeMeasureSpec(cap.toInt(), MeasureSpec.AT_MOST)
            for (index in 0 until childCount) {
                (getChildAt(index) as? AskRow)?.wide(wide)
                getChildAt(index).measure(childWidth, childHeight)
            }
            setMeasuredDimension(width, current?.measuredHeight ?: 0)
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            for (index in 0 until childCount) {
                val child = getChildAt(index)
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

        // A press on the deck's own ground (a land row's words, between buttons) comes here with no child to take it.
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
                    // Past the first or the last card it gives, a third as far.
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

        // A drag mostly sideways past the touch slop turns the cards: from here the deck's, not a card's.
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
            // The neighbours are wanted now, made or not.
            val wantBefore = items.getOrNull(index - 1)?.let(::madeFor)
            val wantAfter = items.getOrNull(index + 1)?.let(::madeFor)
            if (wantBefore !== before || wantAfter !== after) {
                before = wantBefore
                after = wantAfter
                attach()
            }
            return true
        }

        private fun madeFor(item: DeckItem): View = viewAt(items.indexOf(item))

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

        /** Moves to the card [by] places on, as ‹ or › does. */
        fun go(by: Int) = settle(by)

        /** The card shown leaves ([forward]: to the left, the next one coming in), then [done]. */
        fun leave(forward: Boolean, done: () -> Unit) {
            val incoming = if (forward) items.getOrNull(index + 1) else items.getOrNull(index - 1)
            if (incoming == null) {
                done()
                return
            }
            hold(current ?: return done(), if (forward) null else madeFor(incoming), if (forward) madeFor(incoming) else null)
            animate(if (forward) -width.toFloat() else width.toFloat()) {
                // The card that came in is the one at the answered card's place once the answered one is gone.
                done()
            }
        }

        private fun settle(by: Int) {
            animate(-by * width.toFloat()) { if (by != 0) moved(by) }
        }

        private fun animate(to: Float, end: () -> Unit) {
            settling?.cancel()
            val from = offset
            settling = ValueAnimator.ofFloat(from, to).apply {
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

    // One question, and nothing else that waits: named as the question it is.
    private fun DeckItem.Left.asks(): Boolean = left.items.singleOrNull { it.kind != LeftKind.Offer }?.let { it.kind != LeftKind.Errand && it.kind != LeftKind.Secret } == true

    private companion object {
        /** The most of the room over the keyboard a card takes before it scrolls: the rest is the chat's and the box's. */
        const val SHARE = 0.5f
        /** The same with next to no room: what the box and the space around it leave. */
        const val LOW_SHARE = 0.4f
        /** What the clock's strip, the bar and the box keep of that room, in dp, and the least a card has all the same. */
        const val KEPT = 206
        const val LEAST = 100
        /** A phone on its side, in dp: less room than this under the deck's head, and at least this wide. */
        const val SHORT = 372
        const val WIDE = 560
        /** How far across a card is dragged before letting go turns to its neighbour. */
        const val TURN = 0.3f
        /** A fling this many times the platform's least turns the card however short the drag. */
        const val FLING = 4
        const val SLIDE_MS = 220L
        const val DISABLED = 0.38f
    }
}
