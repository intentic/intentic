package dev.intentic.device.remote

import dev.intentic.device.link.Scheduler
import dev.intentic.device.link.Timer
import dev.intentic.device.protocol.DialPolicy
import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.protocol.RpcError
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** The uplink's WebSocket: OkHttp's in the app, a pipe in a test. */
interface UplinkSocket {
    /** One binary message. False once the socket is gone. */
    fun send(message: ByteArray): Boolean

    fun close()
}

interface UplinkListener {
    fun onOpen(socket: UplinkSocket)

    fun onMessage(message: ByteArray)

    /** Over, once per socket: what the sandbox closed or refused it with (a close code, or an HTTP status), or null when it broke. */
    fun onEnded(code: Int?)
}

fun interface UplinkSockets {
    fun open(url: String, headers: Map<String, String>, listener: UplinkListener): UplinkSocket
}

/** The live screen, as the phone's door to the sandbox reaches it. */
interface RemoteDoor {
    /** `remoteStart`: the screen can be opened from the sandbox when this returns what may be seen and done. */
    fun start(params: JSONObject): JSONObject

    /** The owner's switches arrived, perhaps changed. */
    fun allowedChanged()
}

/** What the sandbox hands a device to be reached with: `remoteStart`'s parameters. */
data class UplinkConfig(val device: String, val token: String, val mediaKey: String)

/**
 * When this phone can be seen and used by a person, and for how long. The sandbox asks for it (`remoteStart`); the phone
 * then dials an uplink of its own beside its link, and netd carries each viewer down it to the [Mirror].
 *
 * A phone lives on a battery, so unlike a computer's the uplink rests between viewers: it closes [LINGER_MS] after the
 * last one left, and the sandbox asks again when somebody opens the screen. One that breaks is dialled again only while
 * somebody was just watching.
 */
class RemoteAccess(
    private val mirror: Mirror,
    private val sockets: UplinkSockets,
    private val scheduler: Scheduler,
    private val workers: Executor,
    private val sandboxUrl: () -> String?,
    /** Why nobody may look now, as a sentence for the person who asked, or null. */
    private val refusal: () -> String?,
    private val info: () -> JSONObject,
    /** Called now and then for as long as somebody watches, so the phone stays awake and its link stays up. */
    private val stillWatched: () -> Unit,
) : RemoteDoor {
    private var config: UplinkConfig? = null
    private var uplink: Uplink? = null
    private var ladder = DialPolicy()
    private var redial: Timer? = null
    private var rest: Timer? = null
    private var pulse: Timer? = null
    private var viewers = 0
    private var wantedUntil = 0L
    private var refusedUntil = 0L
    private val waiting = mutableListOf<CompletableFuture<Unit>>()

    /** The uplink is up when this returns. Called on a thread that may wait. */
    override fun start(params: JSONObject): JSONObject {
        refusal()?.let { throw RpcError(PhoneWire.Error.REFUSED, it) }
        val asked = UplinkConfig(params.getString("device"), params.getString("uplinkToken"), params.getString("mediaKey"))
        val up = CompletableFuture<Unit>()
        scheduler.post { want(asked, up) }
        try {
            up.get(DIAL_PATIENCE_MS, TimeUnit.MILLISECONDS)
        } catch (failed: ExecutionException) {
            throw RpcError(PhoneWire.Error.REFUSED, failed.cause?.message.orEmpty())
        } catch (ignored: TimeoutException) {
            throw RpcError(PhoneWire.Error.INTERNAL, "The phone could not connect its screen to the sandbox in time.")
        }
        return info()
    }

    override fun allowedChanged() {
        if (refusal() == null) mirror.allowedChanged() else end()
    }

    /** Ends every view now. With [holdOff], as the person at the phone pressed Stop, none can start again for a while. */
    fun end(holdOff: Boolean = false) {
        mirror.drop(driversOnly = false)
        scheduler.post {
            if (holdOff) {
                refusedUntil = scheduler.now() + HOLD_OFF_MS
            }
            close()
        }
    }

    /** How many people watch now, from the [Mirror]. */
    fun watching(count: Int) = scheduler.post {
        val before = viewers
        viewers = count
        if (count > 0) {
            rest?.cancel()
            rest = null
            if (before == 0) {
                beat()
            }
        } else if (before > 0) {
            pulse?.cancel()
            pulse = null
            linger()
        }
    }

    private fun want(asked: UplinkConfig, up: CompletableFuture<Unit>) {
        if (scheduler.now() < refusedUntil) {
            up.completeExceptionally(IllegalStateException("The person at the phone just stopped this. Try again in a minute."))
            return
        }
        if (asked != config) {
            close()
            mirror.open(asked.mediaKey)
            config = asked
        }
        linger()
        if (uplink?.isUp == true) {
            up.complete(Unit)
            return
        }
        waiting += up
        if (uplink == null) {
            ladder = DialPolicy()
            dial()
        }
    }

    private fun linger() {
        wantedUntil = scheduler.now() + LINGER_MS
        rest?.cancel()
        rest = scheduler.postDelayed(LINGER_MS) {
            if (viewers == 0) {
                close()
            }
        }
    }

    private fun beat() {
        stillWatched()
        pulse = scheduler.postDelayed(PULSE_MS) { beat() }
    }

    private fun dial() {
        redial?.cancel()
        redial = null
        val to = config ?: return
        val base = sandboxUrl() ?: return close()
        val dialled = Uplink()
        uplink = dialled
        dialled.socket = sockets.open(
            "${base.trimEnd('/').replaceFirst(Regex("^http"), "ws")}$PATH",
            mapOf("authorization" to "Bearer ${to.token}", DEVICE_HEADER to to.device),
            dialled,
        )
    }

    /** One dial, and the session it carries once the sandbox took it. */
    private inner class Uplink : UplinkListener {
        var socket: UplinkSocket? = null
        var isUp = false

        @Volatile
        private var session: Mux? = null

        override fun onOpen(socket: UplinkSocket) {
            session = Mux(socket::send, ::serve)
            scheduler.post { if (uplink === this) up(this) }
        }

        // On the socket's own thread, which keeps their order; what a stream says is read elsewhere, so this never waits.
        override fun onMessage(message: ByteArray) {
            session?.receive(message)
        }

        override fun onEnded(code: Int?) {
            session?.close()
            scheduler.post { if (uplink === this) down(code) }
        }

        fun close() {
            socket?.close()
            session?.close()
        }
    }

    private fun serve(stream: MuxStream) {
        workers.execute {
            try {
                mirror.serve(stream.input, stream.output)
            } catch (ignored: IOException) {
                // The viewer left, or said something that is not HTTP: either way this connection is over.
            } finally {
                stream.close()
            }
        }
    }

    private fun up(dialled: Uplink) {
        dialled.isUp = true
        ladder = DialPolicy()
        waiting.forEach { it.complete(Unit) }
        waiting.clear()
    }

    private fun down(code: Int?) {
        uplink = null
        if (code in FINAL) {
            // Withdrawn, or not known: the sandbox starts it again when it wants it.
            fail("The sandbox does not take this phone's screen ($code).")
            close()
            return
        }
        if (viewers > 0) {
            wantedUntil = scheduler.now() + LINGER_MS
        }
        if (scheduler.now() >= wantedUntil) {
            close()
            return
        }
        redial = scheduler.postDelayed(ladder.dropped(0)) { dial() }
    }

    private fun close() {
        redial?.cancel()
        redial = null
        rest?.cancel()
        rest = null
        config = null
        uplink?.close()
        uplink = null
        fail("The phone stopped showing its screen.")
    }

    private fun fail(why: String) {
        waiting.forEach { it.completeExceptionally(IllegalStateException(why)) }
        waiting.clear()
    }

    private companion object {
        /** `DEVICE_UPLINK_PATH` and `DEVICE_HEADER` (_sandbox/netd/crates/browser-wire/src/uplink.blood). */
        const val PATH = "/system/device-uplink"
        const val DEVICE_HEADER = "x-intentic-device"

        /** Withdrawn by the daemon (`DEVICE_UPLINK_WITHDRAWN`), and the two refusals of an upgrade. A displaced one (4001) dials again. */
        val FINAL = setOf(4003, 401, 403)

        const val DIAL_PATIENCE_MS = 15_000L
        const val LINGER_MS = 60_000L
        const val PULSE_MS = 60_000L
        const val HOLD_OFF_MS = 60_000L
    }
}
