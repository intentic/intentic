package dev.intentic.device.remote

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** netd's end of a phone's uplink: it opens the streams and carries what a viewer, or the daemon, says down them. */
class FakeNetd(serve: (MuxStream) -> Unit) {
    val frames = LinkedBlockingQueue<Frame>()
    private val far = java.util.concurrent.ConcurrentHashMap<Int, FarStream>()
    private var next = 1

    val mux = Mux(::heard, serve)

    class Frame(val type: Int, val flags: Int, val id: Int, val length: Int, val payload: ByteArray)

    fun open(): FarStream {
        val id = next
        next += 2
        val stream = FarStream(id, this)
        far[id] = stream
        mux.receive(Mux.header(Mux.WINDOW_UPDATE, Mux.SYN, id, 0))
        return stream
    }

    private fun heard(message: ByteArray): Boolean {
        val head = ByteBuffer.wrap(message)
        head.get()
        val type = head.get().toInt()
        val flags = head.short.toInt()
        val id = head.int
        val length = head.int
        val frame = Frame(type, flags, id, length, message.copyOfRange(Mux.HEADER, message.size))
        frames += frame
        far[id]?.heard(frame)
        return true
    }
}

/** One stream as netd holds it, granting window as it reads unless a test holds that back. */
class FarStream(val id: Int, private val netd: FakeNetd) {
    private val bytes = LinkedBlockingQueue<Int>()
    var grants = true

    internal fun heard(frame: FakeNetd.Frame) {
        if (frame.type == Mux.DATA) {
            frame.payload.forEach { bytes += it.toInt() and 0xff }
            if (grants && frame.payload.isNotEmpty()) {
                netd.mux.receive(Mux.header(Mux.WINDOW_UPDATE, 0, id, frame.payload.size))
            }
            if (frame.flags and (Mux.FIN or Mux.RST) != 0) {
                bytes += END
            }
        }
    }

    fun say(text: ByteArray) {
        netd.mux.receive(Mux.header(Mux.DATA, 0, id, text.size) + text)
    }

    fun hangUp() = netd.mux.receive(Mux.header(Mux.DATA, Mux.FIN, id, 0))

    fun byte(): Int = bytes.poll(5, TimeUnit.SECONDS) ?: throw AssertionError("the phone said nothing more")

    fun take(count: Int): ByteArray = ByteArray(count) { byte().also { b -> check(b != END) { "the phone hung up" } }.toByte() }

    fun ended(): Boolean {
        while (true) {
            if ((bytes.poll(5, TimeUnit.SECONDS) ?: return false) == END) return true
        }
    }

    /** One HTTP request and its answer: the status and the body, or no body for a switch of protocols. */
    fun ask(request: String): Pair<Int, String> {
        say(request.replace("\n", "\r\n").toByteArray())
        val head = ByteArrayOutputStream()
        while (!head.toString("UTF-8").endsWith("\r\n\r\n")) {
            head.write(byte())
        }
        val lines = head.toString("UTF-8").lines()
        val length = lines.firstOrNull { it.startsWith("content-length:") }?.substringAfter(':')?.trim()?.toInt() ?: 0
        return lines.first().split(' ')[1].toInt() to String(take(length))
    }

    /** A viewer's socket on this stream, opened with [token]. */
    fun watch(token: String, session: String = "screen-0"): Int =
        ask("GET /media/$session?token=$token HTTP/1.1\nhost: x\nconnection: Upgrade\nupgrade: websocket\nsec-websocket-version: 13\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\n\n").first

    /** One masked text frame, as a browser sends it. */
    fun text(message: String) {
        val body = message.toByteArray()
        val mask = byteArrayOf(1, 2, 3, 4)
        val head = if (body.size < 126) byteArrayOf(0x81.toByte(), (0x80 or body.size).toByte()) else byteArrayOf(0x81.toByte(), 0xfe.toByte(), (body.size shr 8).toByte(), body.size.toByte())
        say(head + mask + ByteArray(body.size) { (body[it].toInt() xor mask[it and 3].toInt()).toByte() })
    }

    /** The next message: its opcode and what it carries. */
    fun message(): Pair<Int, ByteArray> {
        val op = byte() and 0x0f
        val size = when (val short = byte()) {
            126 -> (byte() shl 8) or byte()
            127 -> (1..8).fold(0) { sum, _ -> (sum shl 8) or byte() }
            else -> short
        }
        return op to take(size)
    }

    companion object {
        const val END = -1
        const val TEXT = 1
        const val BINARY = 2
        const val CLOSE = 8
    }
}
