package dev.intentic.device.remote

import java.io.IOException
import kotlin.math.max

/** One encoded picture: [key] when a decoder can start from it. */
class Picture(val bytes: ByteArray, val key: Boolean)

/**
 * One person's open media socket: what is said to it, in order, and how many pictures it can take. Its link is measured
 * by the viewer's own acknowledgements: once pictures sit unanswered for longer than the link's round trip explains, the
 * ones after them are left out, and the picture picks up again at a keyframe as soon as the link has drained.
 */
internal class Viewer(
    private val socket: ServerWebSocket,
    claims: Claims,
    /** A browser says when it does not (`h264=0`). */
    val playsH264: Boolean,
    private val now: () -> Long,
    /** This viewer cannot go on without a keyframe. */
    private val wantsKey: () -> Unit,
    /** Its link did not keep up. */
    private val behind: () -> Unit,
) {
    val watchesOnly: Boolean = claims.readOnly

    /** What this viewer shows the picture in, once it said so. */
    @Volatile
    var box: Box? = null

    /** What its last hello said of its input: that it counts. */
    @Volatile
    var drove: Boolean = false

    private sealed interface Out {
        class Say(val text: String) : Out

        class Show(val picture: Picture, val id: Int, val capturedMs: Int) : Out

        class Leave(val code: Int, val reason: String) : Out
    }

    private class Sent(val id: Int, val at: Long, val bytes: Int)

    private val lock = Object()
    private val queue = ArrayDeque<Out>()
    private val unanswered = ArrayDeque<Sent>()
    private var good = claims.exp + MediaWire.TOKEN_GRACE_MS
    private var helloAt: Long? = null
    private var needsKey = true
    private var hidden = false
    private var lastId = 0
    private var roundTrip = 0L
    private var pictures = 0
    private var leaving = false

    fun say(text: String) = synchronized(lock) { put(Out.Say(text)) }

    /** What the pictures after this are. One still waiting is of the shape before it, so it is not sent. */
    fun hello(text: String) = synchronized(lock) {
        unsend()
        unanswered.clear()
        helloAt = now()
        needsKey = true
        put(Out.Say(text))
    }

    /** There is no picture now; the next hello ends it. */
    fun standby(text: String) = synchronized(lock) {
        unsend()
        helloAt = null
        put(Out.Say(text))
    }

    fun show(picture: Picture) {
        var late = false
        synchronized(lock) {
            val started = helloAt
            if (started == null || hidden || leaving || (needsKey && !picture.key)) {
                return
            }
            if (congested()) {
                late = !needsKey
                needsKey = true
                unsend()
            } else {
                needsKey = false
                lastId += 1
                pictures += 1
                val at = now()
                unanswered.addLast(Sent(lastId, at, picture.bytes.size))
                put(Out.Show(picture, lastId, (at - started).toInt()))
            }
        }
        if (late) {
            behind()
        }
    }

    /** The viewer decoded picture [id]. */
    fun answered(id: Int) {
        val drained: Boolean
        synchronized(lock) {
            while (unanswered.isNotEmpty() && unanswered.first().id <= id) {
                val sent = unanswered.removeFirst()
                if (sent.id == id) {
                    val took = now() - sent.at
                    roundTrip = if (roundTrip == 0L) took else (roundTrip * 7 + took) / 8
                }
            }
            drained = waitsForKey()
        }
        if (drained) {
            wantsKey()
        }
    }

    /** Its decoder lost the stream. */
    fun lost() {
        synchronized(lock) {
            unanswered.clear()
            needsKey = true
        }
        wantsKey()
    }

    fun hide() = synchronized(lock) {
        hidden = true
        unsend()
    }

    fun reveal() {
        synchronized(lock) { hidden = false }
        lost()
    }

    /** Whether it would show a picture that came now. */
    fun looking(): Boolean = synchronized(lock) { !hidden && !leaving }

    fun left(): Boolean = synchronized(lock) { leaving }

    /** A fresh token that opens the same access: the socket is good for as long as that one says. */
    fun renew(claims: Claims) = synchronized(lock) {
        if (claims.readOnly == watchesOnly) {
            good = max(good, claims.exp + MediaWire.TOKEN_GRACE_MS)
        }
    }

    fun leave(code: Int, reason: String) = synchronized(lock) {
        if (!leaving) {
            queue.clear()
            put(Out.Leave(code, reason))
            leaving = true
        }
    }

    /** Sends what there is to send until the socket closes. Runs on a thread of its own. */
    fun write(rate: () -> Int) {
        var said = now()
        try {
            while (true) {
                when (val next = take()) {
                    is Out.Say -> socket.text(next.text)
                    is Out.Show -> socket.binary(MediaWire.video(next.picture.key, next.id, next.capturedMs), next.picture.bytes)
                    is Out.Leave -> return socket.close(next.code, next.reason)
                    null -> Unit
                }
                val at = now()
                if (at - said >= STATS_EVERY_MS) {
                    status(at - said, rate())
                    said = at
                    // Where the pictures left out were all it had coming, no answer of its brings the next keyframe.
                    if (synchronized(lock) { waitsForKey() }) {
                        wantsKey()
                    }
                }
            }
        } catch (ignored: IOException) {
            // The socket closed under it, which its reader is told as well.
        }
    }

    private fun status(over: Long, bitsPerSecond: Int) = synchronized(lock) {
        if (now() > good) {
            leave(MediaWire.CLOSE_EXPIRED, "the token expired")
        } else if (pictures > 0) {
            val waiting = unanswered.firstOrNull()?.let { now() - it.at } ?: 0L
            put(Out.Say(MediaWire.stats(roundTrip.toDouble(), bitsPerSecond / 1000, pictures * 1000.0 / over, waiting.toDouble())))
            pictures = 0
        }
    }

    /** The pictures not sent yet are not sent, so no answer to them will come. */
    private fun unsend() {
        if (queue.isEmpty()) {
            return
        }
        var left: HashSet<Int>? = null
        val iterator = queue.iterator()
        while (iterator.hasNext()) {
            val item = iterator.next()
            if (item is Out.Show) {
                (left ?: HashSet<Int>().also { left = it }).add(item.id)
                iterator.remove()
            }
        }
        left?.let { dropped -> unanswered.removeAll { it.id in dropped } }
    }

    /** Its link has room again, and only a keyframe can pick the picture up. */
    private fun waitsForKey(): Boolean = needsKey && helloAt != null && !hidden && !leaving && unanswered.size <= 1

    private fun congested(): Boolean {
        val oldest = unanswered.firstOrNull() ?: return false
        return unanswered.size >= MOST_UNANSWERED || (unanswered.size > 2 && now() - oldest.at > PATIENCE_MS + 2 * roundTrip)
    }

    private fun put(out: Out) {
        if (!leaving) {
            queue.addLast(out)
            lock.notifyAll()
        }
    }

    private fun take(): Out? = synchronized(lock) {
        if (queue.isEmpty()) {
            lock.wait(STATS_EVERY_MS)
        }
        queue.removeFirstOrNull()
    }

    private companion object {
        const val STATS_EVERY_MS = 1_000L
        const val PATIENCE_MS = 400L
        const val MOST_UNANSWERED = 60
    }
}
