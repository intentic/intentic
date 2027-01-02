package dev.intentic.device.remote

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * The phone's end of the one yamux session its uplink carries: netd opens the streams, each of them one HTTP/1.1
 * connection, and the phone only accepts. The session is a byte stream cut into messages wherever the sender liked, so a
 * frame may span two of them.
 *
 * [send] takes one message for the uplink's socket and never blocks. What bounds the bytes waiting there is each stream's
 * window: netd grants more as the viewer behind it reads.
 */
class Mux(private val send: (ByteArray) -> Boolean, private val opened: (MuxStream) -> Unit) {
    private val streams = ConcurrentHashMap<Int, MuxStream>()
    private var pending = EMPTY
    private var pendingLen = 0

    @Volatile
    private var closed = false

    /** The next message off the uplink's socket. Called by its one reader thread. */
    fun receive(message: ByteArray) {
        if (closed || message.isEmpty()) {
            return
        }
        val bytes: ByteArray
        val total: Int
        if (pendingLen == 0) {
            bytes = message
            total = message.size
        } else {
            total = pendingLen + message.size
            if (pending.size < total) {
                var cap = maxOf(pending.size * 2, total)
                if (cap < 0) cap = total
                pending = pending.copyOf(cap)
            }
            message.copyInto(pending, pendingLen)
            bytes = pending
        }
        var at = 0
        while (total - at >= HEADER) {
            val version = bytes[at].toInt()
            val type = bytes[at + 1].toInt()
            val flags = ((bytes[at + 2].toInt() and 0xff) shl 8) or (bytes[at + 3].toInt() and 0xff)
            val id = readInt(bytes, at + 4)
            val length = readInt(bytes, at + 8)
            if (version != 0 || type !in DATA..GO_AWAY || (type == DATA && length !in 0..WINDOW)) {
                throw IOException("not a yamux frame")
            }
            val payload = if (type == DATA) length else 0
            if (total - at - HEADER < payload) {
                break
            }
            frame(type, flags, id, length, bytes, at + HEADER, payload)
            at += HEADER + payload
        }
        val left = total - at
        if (left == 0) {
            pendingLen = 0
            if (pending.size > RETAIN_PENDING) {
                pending = EMPTY
            }
        } else if (bytes === pending) {
            if (at > 0) {
                pending.copyInto(pending, 0, at, total)
            }
            pendingLen = left
        } else {
            if (pending.size < left) {
                pending = ByteArray(maxOf(left, 256))
            }
            bytes.copyInto(pending, 0, at, total)
            pendingLen = left
        }
    }

    /** The uplink is gone: every stream reads as ended and refuses what is written to it. */
    fun close() {
        closed = true
        streams.values.forEach { it.lost() }
        streams.clear()
    }

    private fun frame(type: Int, flags: Int, id: Int, length: Int, bytes: ByteArray, from: Int, count: Int) {
        when (type) {
            PING -> {
                if (flags and SYN != 0) {
                    send(header(PING, ACK, 0, length))
                }
                return
            }
            GO_AWAY -> return
        }
        val stream = (if (flags and SYN != 0) open(id) else streams[id]) ?: return
        if (type == WINDOW_UPDATE) {
            stream.granted(length)
        } else if (count > 0 && !stream.arrived(bytes, from, count)) {
            send(header(DATA, RST, id, 0))
            forget(id)
            stream.lost()
            return
        }
        if (flags and RST != 0) {
            forget(id)
            stream.lost()
        } else if (flags and FIN != 0) {
            stream.finished()
        }
    }

    private fun open(id: Int): MuxStream? {
        if (streams.size >= MOST_STREAMS || streams.containsKey(id)) {
            send(header(DATA, RST, id, 0))
            return null
        }
        val stream = MuxStream(id, ::write) { forget(id) }
        streams[id] = stream
        send(header(WINDOW_UPDATE, ACK, id, 0))
        opened(stream)
        return stream
    }

    private fun write(frame: ByteArray) {
        if (closed || !send(frame)) {
            throw IOException("the uplink is gone")
        }
    }

    private fun forget(id: Int) {
        streams.remove(id)
    }

    companion object {
        const val HEADER = 12
        const val WINDOW = 256 * 1024
        private const val MOST_STREAMS = 64

        const val DATA = 0
        const val WINDOW_UPDATE = 1
        const val PING = 2
        const val GO_AWAY = 3

        const val SYN = 1
        const val ACK = 2
        const val FIN = 4
        const val RST = 8

        private val EMPTY = ByteArray(0)
        private const val RETAIN_PENDING = 64 * 1024

        fun header(type: Int, flags: Int, id: Int, length: Int, payload: Int = 0): ByteArray {
            val out = ByteArray(HEADER + payload)
            out[0] = 0
            out[1] = type.toByte()
            out[2] = (flags ushr 8).toByte()
            out[3] = flags.toByte()
            out[4] = (id ushr 24).toByte()
            out[5] = (id ushr 16).toByte()
            out[6] = (id ushr 8).toByte()
            out[7] = id.toByte()
            out[8] = (length ushr 24).toByte()
            out[9] = (length ushr 16).toByte()
            out[10] = (length ushr 8).toByte()
            out[11] = length.toByte()
            return out
        }

        private fun readInt(bytes: ByteArray, at: Int): Int =
            ((bytes[at].toInt() and 0xff) shl 24) or
                ((bytes[at + 1].toInt() and 0xff) shl 16) or
                ((bytes[at + 2].toInt() and 0xff) shl 8) or
                (bytes[at + 3].toInt() and 0xff)
    }
}

/** Scatter-gather write into a stream's frame chunker, avoiding concatenating WebSocket headers and payloads. */
internal interface ScatterOutput {
    fun writeParts(head: ByteArray, headLen: Int, parts: Array<out ByteArray>, totalSize: Int)
}

/** One accepted stream: blocking reads and writes, for the one thread that reads it and whoever takes turns writing it. */
class MuxStream internal constructor(private val id: Int, private val write: (ByteArray) -> Unit, private val done: () -> Unit) {
    private val lock = Object()
    private val chunks = ArrayDeque<ByteArray>()
    private var offset = 0
    private var held = 0
    private var owed = 0
    private var window = Mux.WINDOW
    private var theirEnd = false
    private var ourEnd = false
    private var lost = false

    val input: InputStream = object : InputStream() {
        override fun read(): Int = takeOne()

        override fun read(into: ByteArray, at: Int, most: Int): Int = take(into, at, most)
    }

    val output: OutputStream = object : OutputStream(), ScatterOutput {
        override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

        override fun write(from: ByteArray, at: Int, count: Int) = put(from, at, count)

        override fun writeParts(head: ByteArray, headLen: Int, parts: Array<out ByteArray>, totalSize: Int) = putParts(head, headLen, parts, totalSize)

        override fun close() = this@MuxStream.close()
    }

    /** Ends this side. What the far end still sends is dropped until it ends its own. */
    fun close() {
        synchronized(lock) {
            if (lost || ourEnd) {
                return
            }
            ourEnd = true
            chunks.clear()
            lock.notifyAll()
        }
        try {
            write(Mux.header(Mux.DATA, Mux.FIN, id, 0))
        } catch (ignored: IOException) {
            // The uplink went first, which ends the stream as well as this would have.
        }
        synchronized(lock) {
            if (theirEnd) {
                done()
            }
        }
    }

    internal fun arrived(bytes: ByteArray, from: Int, count: Int): Boolean {
        val grant: Int
        synchronized(lock) {
            if (held + owed + count > Mux.WINDOW) {
                return false
            }
            if (!ourEnd) {
                chunks.addLast(bytes.copyOfRange(from, from + count))
                held += count
                lock.notifyAll()
                return true
            }
            grant = count
        }
        write(Mux.header(Mux.WINDOW_UPDATE, 0, id, grant))
        return true
    }

    internal fun granted(more: Int) {
        synchronized(lock) {
            window += more
            lock.notifyAll()
        }
    }

    internal fun finished() {
        synchronized(lock) {
            theirEnd = true
            lock.notifyAll()
            if (ourEnd) {
                done()
            }
        }
    }

    internal fun lost() {
        synchronized(lock) {
            lost = true
            chunks.clear()
            lock.notifyAll()
        }
    }

    private fun takeOne(): Int {
        val value: Int
        var grant = 0
        synchronized(lock) {
            while (chunks.isEmpty()) {
                if (theirEnd || ourEnd || lost) {
                    return -1
                }
                lock.wait()
            }
            val first = chunks.first()
            value = first[offset].toInt() and 0xff
            offset += 1
            if (offset == first.size) {
                chunks.removeFirst()
                offset = 0
            }
            held -= 1
            owed += 1
            if (owed >= Mux.WINDOW / 2 && !theirEnd) {
                grant = owed
                owed = 0
            }
        }
        if (grant > 0) {
            write(Mux.header(Mux.WINDOW_UPDATE, 0, id, grant))
        }
        return value
    }

    private fun take(into: ByteArray, at: Int, most: Int): Int {
        if (most == 0) {
            return 0
        }
        val taken: Int
        var grant = 0
        synchronized(lock) {
            while (chunks.isEmpty()) {
                if (theirEnd || ourEnd || lost) {
                    return -1
                }
                lock.wait()
            }
            val first = chunks.first()
            taken = minOf(most, first.size - offset)
            first.copyInto(into, at, offset, offset + taken)
            offset += taken
            if (offset == first.size) {
                chunks.removeFirst()
                offset = 0
            }
            held -= taken
            owed += taken
            if (owed >= Mux.WINDOW / 2 && !theirEnd) {
                grant = owed
                owed = 0
            }
        }
        if (grant > 0) {
            write(Mux.header(Mux.WINDOW_UPDATE, 0, id, grant))
        }
        return taken
    }

    private fun put(from: ByteArray, at: Int, count: Int) {
        var sent = 0
        while (sent < count) {
            val now = reserve(count - sent)
            val frame = Mux.header(Mux.DATA, 0, id, now, payload = now)
            from.copyInto(frame, Mux.HEADER, at + sent, at + sent + now)
            write(frame)
            sent += now
        }
    }

    private fun putParts(head: ByteArray, headLen: Int, parts: Array<out ByteArray>, totalSize: Int) {
        val total = headLen + totalSize
        var sent = 0
        var partIdx = -1
        var partOff = 0
        while (sent < total) {
            val now = reserve(total - sent)
            val frame = Mux.header(Mux.DATA, 0, id, now, payload = now)
            var dst = Mux.HEADER
            var need = now
            while (need > 0) {
                val src: ByteArray
                val srcLen: Int
                if (partIdx < 0) {
                    src = head
                    srcLen = headLen
                } else {
                    src = parts[partIdx]
                    srcLen = src.size
                }
                val avail = srcLen - partOff
                if (avail <= 0) {
                    partIdx += 1
                    partOff = 0
                    continue
                }
                val take = minOf(need, avail)
                src.copyInto(frame, dst, partOff, partOff + take)
                dst += take
                partOff += take
                need -= take
            }
            write(frame)
            sent += now
        }
    }

    private fun reserve(remaining: Int): Int =
        synchronized(lock) {
            while (window <= 0 && !lost && !ourEnd) {
                lock.wait()
            }
            if (lost || ourEnd) {
                throw IOException("the stream is closed")
            }
            minOf(remaining, window, MOST_IN_A_FRAME).also { window -= it }
        }

    private companion object {
        /** Short enough that a keyframe does not hold up what the other streams have to say. */
        const val MOST_IN_A_FRAME = 32 * 1024
    }
}
