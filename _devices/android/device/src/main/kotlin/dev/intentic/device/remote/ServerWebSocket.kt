package dev.intentic.device.remote

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/** The phone's end of a viewer's WebSocket, after the handshake. One thread reads it; any may send. */
class ServerWebSocket(private val input: InputStream, private val output: OutputStream) {
    private val lock = Any()
    private var closing = false

    // Owned by the one reader thread: reduces synchronized MuxStream calls from ~7 per message to one per batch.
    private var readBuf: ByteArray? = null
    private var readPos = 0
    private var readEnd = 0
    private var maskBuf: ByteArray? = null

    /** The next text the viewer sent, or null once it closed. Pings are answered here; it has nothing to say in binary. */
    fun read(): String? {
        var message: ByteArrayOutputStream? = null
        while (true) {
            val first = readByte()
            if (first < 0) {
                return null
            }
            val op = first and 0x0f
            val payload = payload()
            when (op) {
                CONTINUED, TEXT, BINARY -> {
                    if (message == null) {
                        if (first and FINAL != 0) {
                            return String(payload, Charsets.UTF_8)
                        }
                        message = ByteArrayOutputStream(maxOf(payload.size * 2, 256))
                    } else if (message.size() + payload.size > MOST_MESSAGE) {
                        throw IOException("the message is too long")
                    }
                    message.write(payload)
                    if (first and FINAL != 0) {
                        return message.toString(Charsets.UTF_8.name())
                    }
                }
                PING -> frame(PONG, payload)
                PONG -> Unit
                CLOSE -> {
                    val code = if (payload.size >= 2) ((payload[0].toInt() and 0xff) shl 8) or (payload[1].toInt() and 0xff) else NORMAL
                    close(code, "")
                    return null
                }
                else -> throw IOException("not a WebSocket frame")
            }
        }
    }

    fun text(message: String) = frame(TEXT, message.toByteArray())

    fun binary(vararg parts: ByteArray) = frame(BINARY, *parts)

    /** Says goodbye once, and nothing after it. */
    fun close(code: Int, reason: String) {
        synchronized(lock) {
            if (closing) {
                return
            }
            frame(CLOSE, byteArrayOf((code shr 8).toByte(), code.toByte()), reason.toByteArray())
            closing = true
        }
    }

    private fun payload(): ByteArray {
        val second = need()
        val size = when (val short = second and 0x7f) {
            126 -> long(2)
            127 -> long(8)
            else -> short.toLong()
        }
        if (second and MASKED == 0 || size !in 0..MOST_MESSAGE) {
            throw IOException("not a frame a browser sends")
        }
        val mask = maskBuf ?: ByteArray(4).also { maskBuf = it }
        readFully(mask, 4)
        val count = size.toInt()
        val bytes = ByteArray(count)
        readFully(bytes, count)
        val m0 = mask[0].toInt()
        val m1 = mask[1].toInt()
        val m2 = mask[2].toInt()
        val m3 = mask[3].toInt()
        var at = 0
        val limit = count - 3
        while (at < limit) {
            bytes[at] = (bytes[at].toInt() xor m0).toByte()
            bytes[at + 1] = (bytes[at + 1].toInt() xor m1).toByte()
            bytes[at + 2] = (bytes[at + 2].toInt() xor m2).toByte()
            bytes[at + 3] = (bytes[at + 3].toInt() xor m3).toByte()
            at += 4
        }
        while (at < count) {
            bytes[at] = (bytes[at].toInt() xor mask[at and 3].toInt()).toByte()
            at += 1
        }
        return bytes
    }

    private fun long(bytes: Int): Long {
        var sum = 0L
        for (i in 0 until bytes) {
            sum = (sum shl 8) or need().toLong()
        }
        return sum
    }

    private fun buffer(): ByteArray = readBuf ?: ByteArray(4096).also { readBuf = it }

    private fun readByte(): Int {
        val buf = buffer()
        if (readPos >= readEnd) {
            val got = input.read(buf, 0, buf.size)
            if (got < 0) {
                return -1
            }
            readPos = 0
            readEnd = got
        }
        return buf[readPos++].toInt() and 0xff
    }

    private fun need(): Int = readByte().also { if (it < 0) throw EOFException() }

    private fun readFully(into: ByteArray, count: Int) {
        val buf = buffer()
        var at = 0
        val buffered = readEnd - readPos
        if (buffered > 0) {
            val take = minOf(buffered, count)
            buf.copyInto(into, 0, readPos, readPos + take)
            readPos += take
            at = take
        }
        while (at < count) {
            if (count - at < buf.size) {
                val got = input.read(buf, 0, buf.size)
                if (got < 0) {
                    throw EOFException()
                }
                val take = minOf(got, count - at)
                buf.copyInto(into, at, 0, take)
                readPos = take
                readEnd = got
                at += take
            } else {
                val got = input.read(into, at, count - at)
                if (got < 0) {
                    throw EOFException()
                }
                at += got
            }
        }
    }

    private fun frame(op: Int, vararg parts: ByteArray) {
        var size = 0
        for (part in parts) {
            size += part.size
        }
        val head: ByteArray
        val headLen: Int
        when {
            size < 126 -> {
                headLen = 2
                head = byteArrayOf((FINAL or op).toByte(), size.toByte())
            }
            size < 65536 -> {
                headLen = 4
                head = byteArrayOf((FINAL or op).toByte(), 126, (size ushr 8).toByte(), size.toByte())
            }
            else -> {
                headLen = 10
                val n = size.toLong()
                head = byteArrayOf(
                    (FINAL or op).toByte(), 127,
                    (n ushr 56).toByte(), (n ushr 48).toByte(), (n ushr 40).toByte(), (n ushr 32).toByte(),
                    (n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte(),
                )
            }
        }
        synchronized(lock) {
            if (closing) {
                throw IOException("the socket is closed")
            }
            if (output is ScatterOutput) {
                output.writeParts(head, headLen, parts, size)
            } else {
                output.write(head, 0, headLen)
                for (part in parts) {
                    if (part.isNotEmpty()) {
                        output.write(part)
                    }
                }
            }
        }
    }

    private companion object {
        const val FINAL = 0x80
        const val MASKED = 0x80
        const val CONTINUED = 0
        const val TEXT = 1
        const val BINARY = 2
        const val CLOSE = 8
        const val PING = 9
        const val PONG = 10
        const val NORMAL = 1000

        /** A picture on the clipboard is the longest thing a viewer sends. */
        const val MOST_MESSAGE = 16L * 1024 * 1024
    }
}
