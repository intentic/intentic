package dev.intentic.app.conversation

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import androidx.browser.customtabs.CustomTabsIntent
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
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.sandboxPort
import java.util.TimeZone

/**
 * The conversation's list: a RecyclerView whose count and notifications follow Event.Rows exactly, over the layouts a
 * [RowCache] makes. It stays on the newest row until the reader scrolls away from it ([Follow]), whatever else resizes
 * it (the keyboard, a rotation, the deck), asks for the page above ([older]) when the top comes into view, and says
 * once, from inside the frame that first draws rows, that it is drawing them ([drawn]). With [alone] set, a row's links
 * into the sandbox (its other conversations, its files) go nowhere: the access stops at this conversation, and the
 * screens behind them would only refuse.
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
) {
    private val main = Handler(Looper.getMainLooper())
    private val counter = RowCount()
    private val rows = TranscriptAdapter({ rowsFor() }, look, ui, actions, ::pressed, ::keep)
    private val side = 2 * look.dp(TranscriptAdapter.SIDE)
    // Made now, at the screen's width, so the core's first rows can be laid out before the list is (early).
    @Volatile private var cache: RowCache? = RowCache(CoreRows(agent.orEmpty()), look, context.resources.displayMetrics.widthPixels - side)
    private var asking = false

    var agent: String? = agent
        set(value) {
            field = value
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

    /** The list is at its bottom, and stays there as rows come. */
    val following: Boolean get() = follow.following

    /** Rows, other than hidden ones, that came below while the list was away from its bottom. */
    var fresh = 0
        private set

    val view: RecyclerView = RecyclerView(context).apply {
        layoutManager = Rows(context).apply { stackFromEnd = true }
        adapter = rows
        itemAnimator = null
        setItemViewCacheSize(VIEW_CACHE)
        addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrollStateChanged(view: RecyclerView, newState: Int) {
                when (newState) {
                    RecyclerView.SCROLL_STATE_DRAGGING -> follow.dragged()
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
                // The row opens downwards, as on the web: its top stays where the finger found it (see [hold]), and the
                // list stops following, since the reader is reading that row.
                view.layoutManager?.findViewByPosition(index)?.let { holding = index to it.top }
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
            alone && (target.startsWith(AGENT) || target.startsWith(FILE) || port != null) -> return
            target.startsWith(AGENT) -> context.startActivity(ConversationActivity.intent(context, target.removePrefix(AGENT)))
            target.startsWith(FILE) -> {
                val reference = target.removePrefix(FILE)
                val line = LINE.find(reference)
                val path = if (line == null) reference else reference.substring(0, line.range.first)
                val address = "/workspace/" + path.trimStart('/').split('/').joinToString("/") { Uri.encode(it) }
                WebActivity.open(context, WebActivity.onSandbox(address, AppState.snapshot.open) + (line?.let { "#L${it.groupValues[1]}" } ?: ""), path.trimEnd('/').substringAfterLast('/'))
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

    // The row a press opened or folded, and where its top was: kept there when its new height is first drawn.
    private var holding: Pair<Int, Int>? = null

    // A row swapped for its selectable stand-in, or back: the list lays out from its end, so a stand-in of another
    // height (a code block wraps in it) would move every row above it; its top is kept instead.
    private fun keep(index: Int) {
        val top = view.layoutManager?.findViewByPosition(index)?.top ?: return
        holding = index to top
        leave()
        hold()
    }

    private fun hold() {
        val (index, top) = holding ?: return
        holding = null
        view.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                view.viewTreeObserver.removeOnPreDrawListener(this)
                val moved = (view.layoutManager?.findViewByPosition(index)?.top ?: return true) - top
                if (moved == 0) return true
                view.scrollBy(0, moved)
                return false
            }
        })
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
        // A row the stream changes is gathered and rebuilt once at the next frame, however many patches reach it before.
        if (notice is Notice.Changed && live) {
            cache.changed(notice.at, notice.count)
            for (index in notice.at until notice.at + notice.count) streamed.add(index)
            if (!framing) {
                framing = true
                Choreographer.getInstance().postFrameCallback(frame)
            }
            hold()
            return
        }
        settle()
        val pinned = follow.following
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
            // A change outside a stream (a card answered): laid out again when the list binds it.
            is Notice.Changed -> {
                cache.changed(notice.at, notice.count)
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
        if (notice !is Notice.Changed) reader?.changed()
        hold()
        main.post(::askOlder)
    }

    // Whether the list still follows its bottom after it moved by [dy]; one that follows yet was left short of it by
    // anything but the reader goes back.
    private fun moved(dy: Int) {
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
    private fun toFoot(last: Int) = view.scrollToPosition(last)

    // The reader went somewhere in the conversation themselves: the list stops following until it is back at the bottom.
    private fun leave() {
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
        val last = rows.count - 1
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
        val words = row.said?.let { row.text.substring(it.first, it.last + 1) }?.takeIf { it.isNotBlank() } ?: row.text.toString()
        return words.replace(GLYPH_PLACE, "").replace(SPACES, " ").trim()
    }

    private val streamed = java.util.TreeSet<Int>()
    private var framing = false
    private val frame = Choreographer.FrameCallback {
        framing = false
        settle()
    }

    // The streamed rows gathered since the last frame, each rebuilt once, here on the main thread in this frame before it
    // is drawn. Measured on a Galaxy S10 with the spike's bench (stream scenario, no late frames either way): a thread of
    // their own beside the frame cost 8.4 s of CPU, against 6.3 s here; the background workers, on the little cores,
    // landed rows frames late (the spike's finding).
    private fun settle() {
        if (streamed.isEmpty()) return
        val cache = rowsFor()
        for (index in streamed) {
            if (index >= rows.count) continue
            cache.build(index, growing = live)
            rows.notifyItemChanged(index, REBUILT)
        }
        streamed.clear()
    }

    fun close() {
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
    private fun askOlder() {
        if (agent == null || !more || asking) return
        if ((view.layoutManager as LinearLayoutManager).findFirstVisibleItemPosition() in 0..OLDER_WITHIN) {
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

    /**
     * The list's layout, which leaves its place alone for the row a long press made selectable: that row takes focus,
     * and a list scrolls a focused child's whole height on screen, which for a tall row was a jump of hundreds of
     * pixels under the finger (the native inventory's long-press jump).
     */
    private class Rows(context: Context) : LinearLayoutManager(context) {
        override fun onRequestChildFocus(parent: RecyclerView, state: RecyclerView.State, child: View, focused: View?): Boolean =
            child is SelectableRow || super.onRequestChildFocus(parent, state, child, focused)

        override fun requestChildRectangleOnScreen(parent: RecyclerView, child: View, rect: Rect, immediate: Boolean, focusedChildVisible: Boolean): Boolean =
            if (child is SelectableRow) false else super.requestChildRectangleOnScreen(parent, child, rect, immediate, focusedChildVisible)
    }

    private companion object {
        const val TAG = "Transcript"
        const val PREFS = "transcript"
        /** "Always show steps": the web's account-wide `ui-chat-show-tool-calls`, kept by this app per install for now. */
        const val SHOW_STEPS = "show_steps"
        const val AGENT = "agent:"
        const val FILE = "file:"
        /** A file reference's line, as `path:12` or `path:12:3`. */
        val LINE = Regex(""":(\d+)(?::\d+)?$""")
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
        val REBUILT = Any()
    }
}

/** Rows from the core's open conversation for [agent]. */
private class CoreRows(private val agent: String) : RowSource {
    override fun row(index: Int, out: Array<String?>): IntArray? = Core.row(agent, index, out)

    override fun card(index: Int): String? = Core.card(agent, index)

    override fun pageId(index: Int): String? = Core.pageId(agent, index)
}
