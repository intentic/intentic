package dev.intentic.app.push

import android.content.Context
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.Standing
import dev.intentic.app.state.AppState
import java.util.concurrent.ConcurrentHashMap

/**
 * Takes a waiting notification away once the core learns its ask was answered elsewhere, on the board or the web
 * (redesign area 7). The core learns it from the open sandbox's roster while its link is live: a card that no longer
 * waits on anyone, or is gone, settles every ask of its ([Notice.onCard]; an alert is over when the daemon says so). A board said before the link came up may be the
 * one kept from long ago, so only a board that changes while live counts. The daemon's own withdrawal (a message under
 * the same tag) and the asks read as a message arrives settle the rest (NotifyService).
 *
 * The link is live only while the app is in sight, so the board coming live is also the person seeing it: the open
 * sandbox's summary of what finished goes then.
 */
object Settle {
    /** A waiting notification on screen: what it is about. */
    data class Shown(val tag: String, val sandbox: String, val agent: String?, val asked: String?)

    private val shown = ConcurrentHashMap<String, Shown>()
    @Volatile private var read = false

    fun posted(notice: Notice) {
        if (!notice.onCard) return
        shown[notice.key] = Shown(notice.key, notice.sandbox, notice.agent, notice.asked)
    }

    fun gone(tag: String) {
        shown.remove(tag)
    }

    /** From the app's start, for as long as it lives. */
    fun watch(context: Context) {
        val app = context.applicationContext
        var live = false
        var board: List<BoardCard>? = null
        AppState.watch { snapshot ->
            val cards = snapshot.board
            if (snapshot.link !is LinkState.Live || cards == null) {
                live = false
                return@watch
            }
            if (!live) {
                live = true
                board = cards
                snapshot.open?.let(Shade(app)::caughtUp)
                return@watch
            }
            if (cards === board) return@watch
            board = cards
            val open = snapshot.open ?: return@watch
            settle(app, open, cards)
        }
    }

    private fun settle(context: Context, sandbox: String, cards: List<BoardCard>) {
        val shade = Shade(context)
        if (!read) {
            // After a restart the process remembers nothing: what is on screen says what was posted.
            read = true
            shade.waitingOnScreen().forEach { shown.putIfAbsent(it.tag, it) }
        }
        if (shown.isEmpty()) return
        for (each in stale(shown.values, sandbox, cards)) shade.cancel(each.tag, each.sandbox)
    }

    /** The notifications in [sandbox] whose agent no longer waits on anyone there, by [cards], the live board. */
    fun stale(shown: Collection<Shown>, sandbox: String, cards: List<BoardCard>): List<Shown> {
        val byId = cards.associateBy { it.id }
        return shown.filter { each ->
            val agent = each.agent ?: return@filter false
            each.sandbox == sandbox && byId[agent].let { card -> card == null || !waits(card) }
        }
    }

    private fun waits(card: BoardCard): Boolean = card.ask != null || card.standing in PARKED

    /** The corners of a card parked on a person (the core's `reason`, its parks and the daemon's `awaiting`). */
    private val PARKED = setOf(
        Standing.ApprovalNeeded,
        Standing.Question,
        Standing.Permission,
        Standing.NeedsYou,
        Standing.SetupNeeded,
        Standing.ReleaseNeeded,
        Standing.WaitingOn,
    )
}
