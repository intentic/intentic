package dev.intentic.app.push

import android.os.SystemClock
import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import dev.intentic.app.R
import dev.intentic.app.call.Ring
import dev.intentic.app.call.Ringing
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestNotificationInner
import dev.intentic.app.core.RequestNotifyCardInner
import dev.intentic.app.core.RequestPendingAsksInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.state.Vocabulary
import dev.intentic.device.IntenticDevice
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The relay's data-only `{kind: "notify", tag, url, sandbox, requireInteraction?, silent?, quiet?}`: no words ride through
 * Google. The core fetches them from the sandbox over the person's own session (`GET /push/notification`), and the
 * notification is drawn under the message's tag, so a newer one under the same tag replaces it. When the sandbox no
 * longer has the words (or cannot be reached), generic ones stand in: a high-priority message must show something.
 *
 * Beside the words, and at the same time, the core reads what the notification can answer (redesign area 7): the asks
 * its agent waits on (`PendingAsks`) for a waiting one, or the agent's card (`NotifyCard`) for news, whose work may be
 * ready to land. The notification is posted as soon as its words are here, and drawn again with its buttons when that
 * read comes, so the read never holds it back. An ask the read no longer finds was answered elsewhere: the notification
 * goes. The daemon's withdrawal of what waited (the same tag, silent) takes its notification away. News of a
 * conversation is not shown while that conversation is the one on screen ([InFront]).
 *
 * One with a call in it (`call`, `callVideo?`, `callUntil`) is somebody calling now: it rings ([Ringing]) before a word of
 * it is fetched.
 */
class NotifyService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = PushSupport.tokenIs(token)

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        // This phone as a sandbox's tool (device/IntenticPhone.kt): a call waits on it, so it dials in. Shows nothing.
        if (data["kind"] == "wake") {
            IntenticDevice.woken(this)
            return
        }
        if (data["kind"] != "notify") {
            return
        }
        val ring = Ring.of(data)
        if (ring != null) {
            ring(ring, message.sentTime)
            return
        }
        val began = SystemClock.elapsedRealtime()
        val tag = data["tag"] ?: "intentic"
        // The daemon's word that a call rings no more comes under the call's own tag, to say it was missed or to say nothing.
        if (tag.startsWith(Ring.CALL)) Ringing.stop(this, tag)
        val sandbox = data["sandbox"].orEmpty()
        val shade = Shade(this)
        val sent = Notice(
            tag = tag,
            sandbox = sandbox,
            title = getString(R.string.app_name),
            body = "",
            url = data["url"],
            waiting = data["requireInteraction"] == "true",
            silent = data["silent"] == "true",
            quiet = data["quiet"] == "true",
        )
        if (sent.withdrawn) {
            shade.cancel(sent)
            return
        }
        // Runs on Firebase's worker thread, which may wait: this is the window Android gives a message to be handled.
        val words = Waiting<Outcome>()
        val read = Waiting<Read>()
        val agent = sent.agent
        // An assistant's message, the summary and an alert, whose card is the web's, have nothing here to answer or land:
        // nothing to read, so they are drawn whole, once, and ring once.
        val whole = sent.assistant || sent.summary || sent.alert
        if (whole) read.put(Read())
        CoreStart.then {
            Calls.send(Request.Notification(RequestNotificationInner(sandbox = sandbox, tag = tag)), words::put)
            when {
                whole -> Unit
                agent == null || sandbox.isEmpty() -> read.put(Read())
                sent.asked != null -> Calls.send(Request.PendingAsks(RequestPendingAsksInner(agent = agent, sandbox = sandbox))) { outcome ->
                    read.put(Read(asks = (outcome as? Outcome.Asks)?.content?.asks))
                }
                sent.tag.startsWith(Notice.NEED) -> read.put(Read())
                else -> Calls.send(Request.NotifyCard(RequestNotifyCardInner(sandbox = sandbox, agent = agent))) { outcome ->
                    val said = (outcome as? Outcome.Card)?.content
                    read.put(Read(card = said?.card, words = Vocabulary.of(handsOff = said?.handsOff == true)))
                }
            }
        }
        val said = (words.take(WORDS_MS) as? Outcome.Notification)?.content
        if (said == null && notTheirs(AppState.snapshot, sandbox)) return
        val notice = sent.copy(
            title = said?.title ?: if (sent.assistant) getString(R.string.agents_session_kind_home) else sent.title,
            body = said?.body ?: when {
                sent.assistant -> ""
                sent.waiting -> getString(R.string.chat_chat_quick_bar_agent_waiting_for_you)
                sent.summary || tag.startsWith(Notice.TURN) -> getString(R.string.shell_desktop_signal_finished)
                else -> ""
            },
            url = said?.url ?: sent.url,
            waiting = sent.waiting || said?.requireInteraction == true,
            silent = sent.silent || said?.silent == true,
            quiet = sent.quiet || said?.quiet == true,
        )
        if (notice.withdrawn) {
            shade.cancel(notice)
            return
        }
        // A moment's grace, so a read that comes with the words is drawn with them rather than a frame after.
        val early = read.take(GRACE_MS)
        shade.post(notice, early?.let { offer(notice, it) })
        if (early == null) {
            val late = read.take(READ_MS - (SystemClock.elapsedRealtime() - began))
            shade.post(notice, late?.let { offer(notice, it) } ?: Offers.OPEN_ONLY)
        }
        Log.i(TAG, "${notice.tag.substringBefore('-')} drawn in ${SystemClock.elapsedRealtime() - began} ms")
    }

    /**
     * Somebody calls: it rings at once, and says who as soon as the sandbox has. The worker waits for that only a moment,
     * as the message that ends the ring comes after this one on it.
     */
    private fun ring(ring: Ring, sent: Long) {
        if (notTheirs(AppState.snapshot, ring.sandbox)) return
        val left = ring.left(System.currentTimeMillis(), sent)
        if (left == 0L) return
        Ringing.begin(this, ring, left)
        val words = Waiting<Outcome>()
        CoreStart.then {
            Calls.send(Request.Notification(RequestNotificationInner(sandbox = ring.sandbox, tag = ring.tag))) { outcome ->
                val said = (outcome as? Outcome.Notification)?.content
                when {
                    said == null -> if (notTheirs(AppState.snapshot, ring.sandbox)) Ringing.stop(this, ring.tag)
                    // Answered elsewhere already: the message that says so is on its way.
                    said.silent -> Ringing.stop(this, ring.tag)
                    else -> said.title?.let { Ringing.told(this, ring, Ringing.Said(it, said.body?.ifEmpty { null } ?: getString(Ringing.INCOMING))) }
                }
                words.put(outcome)
            }
        }
        words.take(NAME_MS)
    }

    private fun offer(notice: Notice, read: Read): Offer =
        Offers.of(notice, asks = read.asks, card = read.card, canLand = Shade.canLand(notice.sandbox), words = read.words)

    /** What a notification is about, read from its sandbox: the asks its agent waits on, or its card and the words said there. */
    private class Read(val asks: List<AskCard>? = null, val card: BoardCard? = null, val words: Vocabulary = Vocabulary.DEVELOPER)

    /** One answer from the core's thread, taken by the worker thread within a deadline. */
    private class Waiting<T : Any> {
        private val done = CountDownLatch(1)
        @Volatile private var value: T? = null

        fun put(answer: T) {
            value = answer
            done.countDown()
        }

        fun take(ms: Long): T? {
            if (ms > 0) done.await(ms, TimeUnit.MILLISECONDS)
            return value
        }
    }

    companion object {
        /**
         * Whether a message with no words is of an account no longer signed in here: nobody is, or whoever is has no such
         * sandbox. A sign-out takes the phone off the relay, but not one made offline, or a session the platform ended.
         */
        internal fun notTheirs(now: Snapshot, sandbox: String): Boolean = when (now.session) {
            is SessionState.SignedOut -> true
            is SessionState.SignedIn -> sandbox.isNotEmpty() && now.listed && !now.unread && now.sandboxes.none { it.id == sandbox }
            else -> false
        }

        private const val TAG = "IntenticNotify"
        private const val WORDS_MS = 8_000L
        private const val GRACE_MS = 250L
        private const val NAME_MS = 3_000L

        /** Everything within the window Android gives a message (ten seconds): words, then the buttons. */
        private const val READ_MS = 9_000L
    }
}
