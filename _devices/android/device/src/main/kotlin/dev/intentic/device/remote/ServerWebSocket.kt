package dev.intentic.device.remote

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer

/** The phone's end of a viewer's WebSocket, after the handshake. One thread reads it; any may send. */
class ServerWebSocket(private val input: InputStream, private val output: OutputStream) {
    private val lock = Any()
    private var closing = false

    /** The next text the viewer sent, or null once it closed. Pings are answered here; it has nothing to say in binary. */
    fun read(): String? {
        val message = ByteArrayOutputStream()
        while (true) {
            val first = input.read()
            if (first < 0) {
                return null
            }
            val op = first and 0x0f
            val payload = payload()
            when (op) {
                CONTINUED, TEXT, BINARY -> {
                    if (message.size() + payload.size > MOST_MESSAGE) {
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
                    close(if (payload.size >= 2) ByteBuffer.wrap(payload).short.toInt() and 0xffff else NORMAL, "")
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
        val mask = exactly(4)
        val bytes = exactly(size.toInt())
        for (at in bytes.indices) {
            bytes[at] = (bytes[at].toInt() xor mask[at and 3].toInt()).toByte()
        }
        return bytes
    }

    private fun long(bytes: Int): Long = (1..bytes).fold(0L) { sum, _ -> (sum shl 8) or need().toLong() }

    private fun need(): Int = input.read().also { if (it < 0) throw EOFException() }

    private fun exactly(count: Int): ByteArray {
        val bytes = ByteArray(count)
        var at = 0
        while (at < count) {
            val read = input.read(bytes, at, count - at)
            if (read < 0) {
                throw EOFException()
            }
            at += read
        }
        return bytes
    }

    private fun frame(op: Int, vararg parts: ByteArray) {
        val size = parts.sumOf { it.size }
        val head = when {
            size < 126 -> ByteBuffer.allocate(2).put((FINAL or op).toByte()).put(size.toByte())
            size < 65536 -> ByteBuffer.allocate(4).put((FINAL or op).toByte()).put(126).putShort(size.toShort())
            else -> ByteBuffer.allocate(10).put((FINAL or op).toByte()).put(127).putLong(size.toLong())
        }.array()
        val whole = ByteArray(head.size + size)
        head.copyInto(whole)
        var at = head.size
        for (part in parts) {
            part.copyInto(whole, at)
            at += part.size
        }
        synchronized(lock) {
            if (closing) {
                throw IOException("the socket is closed")
            }
            output.write(whole)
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
