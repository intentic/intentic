package dev.intentic.app.conversation

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import androidx.browser.customtabs.CustomTabsIntent
import androidx.recyclerview.widget.ConcatAdapter
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Core
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.EventRowsInner
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestFoldInner
import dev.intentic.app.core.RequestRowSettingsInner
import dev.intentic.app.core.RowChange
import dev.intentic.app.core.Spans
import dev.intentic.app.core.WaitingWords
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.sandboxPort
import java.net.URLEncoder
import java.util.TimeZone

/**
 * The conversation's list: a RecyclerView whose count and notifications follow Event.Rows exactly, over the layouts a
 * [RowCache] makes. It stays on the newest row until the reader scrolls away from it ([Follow]), whatever else resizes
 * it (the keyboard, a rotation, the deck), asks for the page above ([older]) when the top comes into view, and says
 * once, from inside the frame that first draws rows, that it is drawing them ([drawn]). With [alone] set, a row's links
 * into the sandbox (its other conversations, its files) go nowhere: the access stops at this conversation, and the
 * screens behind them would only refuse. A conversation that is [isolated] has its files in a copy of its own. What a
 * notice offers to do about it, [act] does.
 */
class TranscriptList(
    context: Context,
    ui: Ui,
    private val look: RowLook,
    actions: CardActions,
    agent: String?,
    private val older: () -> Unit,
    private val drawn: (Int) -> Unit,
    private val alone: Boolean = false,
    private val isolated: () -> Boolean = { false },
    private val act: (String) -> Unit = {},
    waiting: WaitingView? = null,
) {
    private val main = Handler(Looper.getMainLooper())
    private val counter = RowCount()
    private val rows = TranscriptAdapter({ rowsFor() }, look, ui, actions, ::pressed, ::keep)
    // What waits stands under the last row and scrolls with them; nothing here that counts rows counts it.
    private val foot = waiting?.let(::WaitingAdapter)
    private val side = 2 * look.dp(TranscriptAdapter.SIDE)
    // Made now, at the screen's width, so the core's first rows can be laid out before the list is (early).
    @Volatile private var cache: RowCache? = RowCache(CoreRows(agent.orEmpty()), look, context.resources.displayMetrics.widthPixels - side)
    private var asking = false

    var agent: String? = agent
        set(value) {
            field = value
            back = null
            follow.reset()
            cache?.close()
            cache = null
        }
    var live = false
        private set
    var more = false
        private set

    /** What the chrome over the rows hears as they are read ([Reading]). */
    interface Reader {
        /** The list scrolled by [dy] (toward newer rows when positive), or laid out again (0). */
        fun scrolled(dy: Int)

        /** Whether the list follows its bottom, or how many rows came below it since it stopped, changed. */
        fun moved()

        /** Rows above the ones on screen moved, or the conversation was drawn anew: what was read off them is stale. */
        fun changed()
    }

    var reader: Reader? = null

    private val follow = Follow()

    // Where the conversation's first row here stands in the whole of it (Event.Rows).
    private var first = 0
    // Where the reader was, while the rows to go back to it are on their way, and when that is given up.
    private var back: Place? = null
    private var backUntil = 0L

    /** Where the reader is, to go back to ([goBack]); null at the bottom, where a conversation opens by itself. */
    val place: Place? get() {
        back?.let { return it }
        if (follow.following) return null
        val index = layout.findFirstVisibleItemPosition()
        if (index >= rows.count) return null
        val shown = layout.findViewByPosition(index) ?: return null
        val top = shown.top - view.paddingTop
        val line = (shown as? RowView)?.let { it.row?.lineAt(-top - it.top()) } ?: -1
        return Place(first + index, line, top + if (line < 0) 0 else (shown as RowView).row?.topOf(line) ?: 0)
    }

    /** Shows [place] once its row is here, asking for the pages above until it is; unless the reader goes anywhere meanwhile. */
    fun goBack(place: Place) {
        owe(place)
        goBack()
    }

    private fun owe(place: Place) {
        back = place
        backUntil = SystemClock.uptimeMillis() + BACK_WITHIN
    }

    private fun goBack() {
        val place = back ?: return
        if (rows.count == 0) return
        val index = place.among(first, rows.count, more)
        when {
            // Too late to move what is being read by now.
            SystemClock.uptimeMillis() > backUntil -> back = null
            index == Place.OLDER -> askOlder(true)
            // Not of the rows this phone kept: those the sandbox has are on their way.
            index == Place.GONE -> Unit
            else -> {
                leave()
                val line = if (place.at < 0) 0 else rowsFor().get(index).topOf(place.at) ?: 0
                layout.scrollToPositionWithOffset(index, place.down - line)
            }
        }
    }

    /** The list is at its bottom, and stays there as rows come. */
    val following: Boolean get() = follow.following

    /** Rows, other than hidden ones, that came below while the list was away from its bottom. */
    var fresh = 0
        private set

    private val layout = RowsLayout(context) { moved(0) }

    val view: RecyclerView = RecyclerView(context).apply {
        layoutManager = layout
        adapter = if (foot == null) rows else ConcatAdapter(rows, foot)
        itemAnimator = null
        setItemViewCacheSize(VIEW_CACHE)
        addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrollStateChanged(view: RecyclerView, newState: Int) {
                when (newState) {
                    RecyclerView.SCROLL_STATE_DRAGGING -> {
                        back = null
                        follow.dragged()
                    }
                    RecyclerView.SCROLL_STATE_IDLE -> follow.settled()
                }
            }

            override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
                askOlder()
                moved(dy)
                reader?.scrolled(dy)
            }
        })
        // The keyboard came or went, the screen turned, the deck or the composer changed height: a list that follows
        // is put back on its bottom, after the layout that moved it.
        addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (bottom - top != oldBottom - oldTop && follow.following) post(::stay)
        }
    }

    init {
        whenDrawn()
        // Before the conversation is asked for (the screen asks once the core is up, after this), so its first rows
        // come in the reader's language, steps setting and time zone.
        CoreStart.then { settle(context) }
    }

    /** What the core's rows read from this app: the language its strings are in, "Always show steps", the time zone. */
    private fun settle(context: Context) {
        val locale = context.resources.configuration.locales[0].toLanguageTag()
        val steps = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(SHOW_STEPS, false)
        val offset = TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000
        Calls.send(Request.RowSettings(RequestRowSettingsInner(locale = locale, showSteps = steps, utcOffsetMinutes = offset)))
    }

    // A tap on a row's press (RowView): a part opened or folded, a link followed, or every run's steps shown.
    private fun pressed(index: Int, action: Int, value: Int) {
        val agent = agent ?: return
        when (action) {
            Spans.ACT_FOLD -> {
                // The row opens downwards, as on the web: the list stops following, since the reader is reading that row,
                // and so its top stays where the finger found it.
                leave()
                Calls.send(Request.Fold(RequestFoldInner(agent = agent, index = index.toUInt(), part = value.toUInt())))
            }
            Spans.ACT_TARGET -> Core.rowTarget(agent, index, value)?.let(::go)
            Spans.ACT_STEPS -> {
                view.context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(SHOW_STEPS, value == 1).apply()
                settle(view.context)
            }
        }
    }

    /**
     * Where a row's target goes: another conversation here, a file in the web's Workspace (at its line), a `localhost`
     * address at the sandbox's port, and any other address in a Custom Tab, or the app that takes its scheme.
     */
    private fun go(target: String) {
        val context = view.context
        val port = sandboxPort(target)
        when {
            target.startsWith(DO) -> act(target.removePrefix(DO))
            alone && (target.startsWith(AGENT) || target.startsWith(FILE) || port != null) -> return
            target.startsWith(AGENT) -> context.startActivity(ConversationActivity.intent(context, target.removePrefix(AGENT)))
            target.startsWith(FILE) -> {
                val reference = target.removePrefix(FILE)
                val path = reference.replace(FILE_LINE, "")
                WebActivity.open(context, WebActivity.onSandbox(fileAddress(reference, agent.takeIf { isolated() }), AppState.snapshot.open), path.trimEnd('/').substringAfterLast('/'))
            }
            port != null -> WebActivity.open(context, WebActivity.onSandbox(port, AppState.snapshot.open), Uri.parse(target).authority.orEmpty())
            else -> try {
                val address = Uri.parse(target)
                if (address.scheme == "http" || address.scheme == "https") {
                    CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, address)
                } else {
                    context.startActivity(Intent(Intent.ACTION_VIEW, address).addCategory(Intent.CATEGORY_BROWSABLE))
                }
            } catch (error: ActivityNotFoundException) {
                Log.w(TAG, "nothing opens ${Uri.parse(target).scheme} links")
            }
        }
    }

    // A row swapped for its selectable stand-in, or back, which may be of another height (a code block wraps in it): its
    // top stays. One picked in its menu goes back to the [top] it was pressed at: the answer written while the menu was
    // open has moved it up the list, maybe out of it, and the word under the finger with it.
    private fun keep(index: Int, top: Int?) {
        layout.still(index, top ?: layout.topOf(index) ?: return)
        leave()
    }

    /**
     * On the core's event thread, before the main thread sees the event: the first Rows of this conversation starts the
     * workers on its last screen of rows, which on a cold start the main thread is still busy drawing an empty list for.
     */
    fun early(event: EventRowsInner) {
        if (event.agent == agent && event.change is RowChange.Reset) cache?.prepare(event.count.toInt(), FIRST_SCREEN)
    }

    fun apply(event: EventRowsInner) {
        live = event.live
        more = event.more
        asking = false
        val notice = counter.apply(event)
        val cache = rowsFor()
        if (notice is Notice.Changed && live) {
            for (index in notice.at until notice.at + notice.count) streamed.add(index)
            goOn()
            return
        }
        settle()
        val pinned = follow.following
        // Every row said anew, as the sandbox's newest page is over the one this phone kept, is no reason to lose the reader's place.
        if (notice is Notice.All && back == null) place?.let(::owe)
        first = event.first.toInt()
        if (!pinned && notice !is Notice.All) layout.still()
        val before = rows.count
        rows.shifted(notice)
        rows.count = counter.count
        when (notice) {
            is Notice.All -> {
                if (!cache.prepared(notice.count)) cache.reset(notice.count)
                // The rows the first frame shows, laid out on every worker at once rather than one by one on this thread.
                cache.buildNow(notice.count - FIRST_SCREEN, notice.count)
                rows.notifyDataSetChanged()
                toFoot(notice.count - 1)
            }
            is Notice.Inserted -> {
                cache.inserted(notice.at, notice.count)
                rows.notifyItemRangeInserted(notice.at, notice.count)
            }
            // A change outside a stream (a card answered): laid out again when the list binds it. An answer that has just
            // ended and is on the screen is from what it had, as each of its words was: a long one's whole would be a late frame.
            is Notice.Changed -> {
                cache.changed(notice.at, notice.count)
                for (index in layout.findFirstVisibleItemPosition()..layout.findLastVisibleItemPosition()) {
                    if (index in notice.at until notice.at + notice.count && cache.latest(index)?.spans != null) cache.build(index, growing = true)
                }
                if (!pinned) layout.findFirstVisibleItemPosition().takeIf { it in notice.at until notice.at + notice.count }?.let { rebuilt(it) { cache.get(it) } }
                rows.notifyItemRangeChanged(notice.at, notice.count, REBUILT)
            }
            is Notice.Removed -> {
                cache.removed(notice.at, notice.count)
                rows.notifyItemRangeRemoved(notice.at, notice.count)
            }
        }
        // A row growing at the bottom needs no scroll: the list lays out from its end, so the rest move up. A new row
        // below the last one does.
        if (pinned && counter.count > 0) toFoot(counter.count - 1)
        // Rows that came below while the reader is up the list are counted for its "↓ 3 new".
        if (notice is Notice.All) {
            fresh = 0
            follow.reset()
            reader?.moved()
        } else if (!pinned && notice is Notice.Inserted && notice.at >= before) {
            fresh += (notice.at until notice.at + notice.count).count { cache.get(it).kind != Spans.VIEW_HIDDEN }
            reader?.moved()
        }
        goBack()
        if (notice !is Notice.Changed) reader?.changed()
        main.post { askOlder() }
    }

    // Whether the list still follows its bottom after it moved by [dy]; one that follows yet was left short of it by
    // anything but the reader goes back.
    private fun moved(dy: Int) {
        // While words are being picked, only the reader's scroll to the bottom has it follow again, no layout that ends there.
        if (dy == 0 && rows.picking) return
        val bottom = !view.canScrollVertically(1)
        if (follow.scrolled(dy, bottom)) {
            if (follow.following) fresh = 0
            reader?.moved()
        }
        if (follow.strayed(bottom)) view.post(::stay)
    }

    private fun stay() {
        if (follow.strayed(!view.canScrollVertically(1)) && rows.count > 0) toFoot(rows.count - 1)
    }

    // Row [last]'s foot on the list's. Laid out from its end, the list puts a row it scrolls to that is taller than
    // itself, or cut off below, with its foot on the list's foot; an offset would put the row's top at the top instead.
    private fun toFoot(last: Int) = view.scrollToPosition(if (waits) last + 1 else last)

    // The reader went somewhere in the conversation themselves: the list stops following until it is back at the bottom.
    private fun leave() {
        back = null
        if (follow.leave()) reader?.moved()
    }

    /** Shows row [index] where the list puts it, as "Show in chat" asks: the list stops following. */
    fun show(index: Int) {
        if (index !in 0 until rows.count) return
        leave()
        view.scrollToPosition(index)
    }

    /** Back to the newest row, following it again: the "↓ 3 new" pill's press. Far off, it jumps most of the way first. */
    fun toBottom() {
        back = null
        val last = rows.count - if (waits) 0 else 1
        if (last < 0) return
        val shown = (view.layoutManager as LinearLayoutManager).findLastVisibleItemPosition()
        if (last - shown > NEAR) view.scrollToPosition(last - NEAR)
        view.smoothScrollToPosition(last)
        fresh = 0
        reader?.moved()
    }

    /** Scrolls row [index] to the top, under the bar: the pinned prompt's press. */
    fun reveal(index: Int) {
        if (index !in 0 until rows.count) return
        leave()
        (view.layoutManager as LinearLayoutManager).scrollToPositionWithOffset(index, 0)
    }

    /** The row of the prompt that starts the turn holding row [index]; -1 when that turn has none here. */
    fun turnStart(index: Int): Int = agent?.takeIf { index in 0 until rows.count }?.let { Core.turnStart(it, index) }?.takeIf { it in 0 until rows.count } ?: -1

    /**
     * What row [index] asked, on one line: a pinned prompt's words, without the files before them and the clock after;
     * the files' names where they are all it said. Without the row's icons: each stands on a U+FFFC that only the row's
     * own span draws, and a plain line would show it as a boxed "OBJ".
     */
    fun promptText(index: Int): String {
        val row = rowsFor().get(index)
        val words = row.said?.let { row.words.substring(it.first, it.last + 1) }?.takeIf { it.isNotBlank() } ?: row.words
        return words.replace(GLYPH_PLACE, "").replace(SPACES, " ").trim()
    }

    // The rows the stream changed since they were last laid out, and those laid out since they were last drawn. A row is laid
    // out once however many patches reach it before, on this thread and between two frames, so that the frame it is then
    // drawn in has only that to do. (2026-12-26) Within the frame it was a quarter of the frame's time. What comes while a
    // frame is due waits for it. Not on a thread of its own: on a Galaxy S10, with the spike's bench, one beside the
    // frame cost 8.4 s of CPU against 6.3 s here, and the background workers, on the little cores, landed rows frames late.
    private val streamed = java.util.TreeSet<Int>()
    private val laid = java.util.TreeSet<Int>()
    private var going = false
    private val layOut = Runnable {
        lay()
        Choreographer.getInstance().postFrameCallback(frame)
    }
    private val frame = Choreographer.FrameCallback {
        going = false
        put()
        if (streamed.isNotEmpty()) goOn()
    }

    private fun goOn() {
        if (going) return
        going = true
        // After the patches that wait on this thread already.
        main.post(layOut)
    }

    private fun lay() {
        val cache = rowsFor()
        for (index in streamed) {
            if (index >= rows.count) continue
            cache.changed(index, 1)
            cache.build(index, growing = live)
            laid.add(index)
        }
        streamed.clear()
    }

    // The rows laid out go on the list, which draws them in its next frame.
    private fun put() {
        if (laid.isEmpty()) return
        val cache = rowsFor()
        if (!follow.following && laid.first() <= layout.findLastVisibleItemPosition()) layout.still()
        for (index in laid) {
            if (index >= rows.count) continue
            rebuilt(index) { cache.get(index) }
            rows.notifyItemChanged(index, REBUILT)
        }
        laid.clear()
    }

    // Everything the stream changed so far, before a change that moves rows.
    private fun settle() {
        lay()
        put()
    }

    // Row [index] laid out anew by [build]. The line a reader up the list has at its top stays there, though something came
    // before it in its row: a step the agent takes is said over what it wrote, which moved an answer being read two lines.
    private inline fun rebuilt(index: Int, build: () -> Built) {
        val shown = layout.findViewByPosition(index) as? RowView
        val was = shown?.row
        val now = build()
        if (was != null && !follow.following) layout.slide(index, was.moved(view.paddingTop - shown.top - shown.top(), now))
    }

    /** How many rows there are. */
    val count: Int get() = rows.count

    /** Whether anything waits under them. */
    val waits: Boolean get() = foot?.waits == true

    /** What waits under the rows ([WaitingView.show]); a list at its bottom stays there. */
    fun waiting(groups: List<WaitingWords>, reopens: Long?, parked: Boolean) {
        if (foot == null || foot.shows(groups, reopens, parked)) return
        val pinned = follow.following
        if (!pinned) layout.still()
        if (foot.show(groups, reopens, parked) && pinned && waits) toFoot(rows.count - 1)
    }

    fun close() {
        main.removeCallbacks(layOut)
        Choreographer.getInstance().removeFrameCallback(frame)
        cache?.close()
    }

    // The layouts for the list's width; made again if that width changes (a split screen resized).
    private fun rowsFor(): RowCache {
        val width = (view.width.takeIf { it > 0 } ?: view.resources.displayMetrics.widthPixels) - side
        val held = cache
        if (held != null && held.width == width) return held
        held?.close()
        val made = RowCache(CoreRows(agent.orEmpty()), look, width)
        made.reset(counter.count)
        cache = made
        // Rows already on screen were laid out at the old width: every one is bound again.
        if (held != null) view.post { rows.notifyDataSetChanged() }
        return made
    }

    // The page above, once the top is in view: older rows go in at 0, and the list keeps its place because it lays out
    // from its end (stackFromEnd), so rows put above what is on screen move nothing.
    private fun askOlder(now: Boolean = false) {
        if (agent == null || !more || asking) return
        if (now || (view.layoutManager as LinearLayoutManager).findFirstVisibleItemPosition() in 0..OLDER_WITHIN) {
            asking = true
            older()
        }
    }

    private fun whenDrawn() {
        view.viewTreeObserver.addOnDrawListener(object : ViewTreeObserver.OnDrawListener {
            private var done = false

            override fun onDraw() {
                if (done || view.childCount == 0) return
                done = true
                // Within the frame, so its end is the end of a frame drawn after `drawn`: what Android's time to full
                // display waits for. Said after it, the screen would have to draw again, which a still one never does.
                drawn(counter.count)
                view.post { view.viewTreeObserver.removeOnDrawListener(this) }
            }
        })
    }

    private companion object {
        const val TAG = "Transcript"
        const val PREFS = "transcript"
        /** "Always show steps": the web's account-wide `ui-chat-show-tool-calls`, kept by this app per install for now. */
        const val SHOW_STEPS = "show_steps"
        const val AGENT = "agent:"
        const val FILE = "file:"
        const val DO = "do:"
        /** What a row's icon stands on (the core's `GLYPH_PLACE`), and the run of spaces left where one was taken out. */
        const val GLYPH_PLACE = "\uFFFC"
        val SPACES = Regex("""\s+""")
        /** Rows laid out before the first frame: more than a phone's screen of them. */
        const val FIRST_SCREEN = 16
        const val VIEW_CACHE = 12
        /** How close to the top the first row on screen may be before the page above is asked for. */
        const val OLDER_WITHIN = 2
        /** How many rows from the bottom "↓" scrolls smoothly; from further off it jumps to this far first. */
        const val NEAR = 12
        /** How long the rows of the reader's last place may take to come before the list stays where it is, ms. */
        const val BACK_WITHIN = 15_000L
        val REBUILT = Any()
    }
}

/** Rows from the core's open conversation for [agent]. */
private class CoreRows(private val agent: String) : RowSource {
    override fun row(index: Int, out: Array<String?>): IntArray? = Core.row(agent, index, out)

    override fun card(index: Int): String? = Core.card(agent, index)

    override fun pageId(index: Int): String? = Core.pageId(agent, index)
}

/** A file reference's line, as `path:12` or `path:12:3`. */
private val FILE_LINE = Regex(""":(\d+)(?::\d+)?$""")

/** Where the web shows the file [reference] names, at its line: the workspace's own, or [agent]'s where its chat has a copy. */
internal fun fileAddress(reference: String, agent: String?): String {
    val line = FILE_LINE.find(reference)
    val path = if (line == null) reference else reference.substring(0, line.range.first)
    val encoded = { part: String -> URLEncoder.encode(part, "UTF-8").replace("+", "%20") }
    val address = "/workspace/" + path.trimStart('/').split('/').joinToString("/", transform = encoded)
    return address + (agent?.let { "?agent=${encoded(it)}" } ?: "") + (line?.let { "#L${it.groupValues[1]}" } ?: "")
}
