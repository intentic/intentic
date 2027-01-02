package dev.intentic.device.adb

import org.bouncycastle.tls.TlsFatalAlert
import org.bouncycastle.tls.TlsFatalAlertReceived
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.DataInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException

/** The debugging daemon no longer knows this app's key: the person forgot it in Android's settings, or Android let it lapse. */
class AdbNotPaired : IOException("the phone's debugging service does not know this app")

/** What a command said, and the code it ended with. */
class ShellResult(val exitCode: Int, val stdout: String, val stderr: String)

/** What the tools ask of the phone's shell user. */
interface AdbShell {
    /** Runs [command] and waits for it. Every value put into it goes through [AdbConnection.quoted]. */
    fun shell(command: String, timeoutMs: Long = 30_000): ShellResult

    /** Opens [service] and hands it [size] bytes of [body]; answers with what it said by the time it closed. */
    fun send(service: String, body: InputStream, size: Long, timeoutMs: Long): String
}

/**
 * One connection to the phone's own debugging daemon over wireless debugging's port, held for one tool call and used by one
 * thread. It speaks as much of adb's protocol as the tools need: a command in the shell with its output and exit code
 * ([shell]), and a service that is handed a file ([send]).
 */
class AdbConnection private constructor(private val socket: Socket, private val input: DataInputStream, private val output: OutputStream) : AdbShell, Closeable {
    private var maxPayload = 4096
    private var lastStream = 0

    private class Message(val command: Int, val arg0: Int, val arg1: Int, val payload: ByteArray)

    override fun shell(command: String, timeoutMs: Long): ShellResult {
        val packets = ByteArrayOutputStream()
        run("shell,v2,raw:$command", null, timeoutMs, packets)
        return shellResult(packets.toByteArray())
    }

    override fun send(service: String, body: InputStream, size: Long, timeoutMs: Long): String {
        val said = ByteArrayOutputStream()
        run(service, Body(body, size), timeoutMs, said)
        return said.toString(Charsets.UTF_8.name())
    }

    private class Body(val from: InputStream, var left: Long)

    private fun run(service: String, body: Body?, timeoutMs: Long, into: ByteArrayOutputStream) {
        val deadline = System.nanoTime() + timeoutMs * 1_000_000
        val local = ++lastStream
        write(OPEN, local, 0, (service + "\u0000").toByteArray(Charsets.UTF_8))
        var remote = 0
        var sendBuf: ByteArray? = null
        // The daemon takes one piece at a time: the next goes out once it said OKAY to the last.
        while (true) {
            val message = read(deadline)
            if (message.arg1 != local) {
                continue
            }
            when (message.command) {
                OKAY -> {
                    remote = message.arg0
                    if (body != null && body.left > 0) {
                        val size = minOf(body.left, maxPayload.toLong()).toInt()
                        val frame = sendBuf?.takeIf { it.size >= HEADER_BYTES + size } ?: ByteArray(HEADER_BYTES + size).also { sendBuf = it }
                        readFully(body.from, frame, HEADER_BYTES, size)
                        body.left -= size
                        writeHeader(frame, WRITE, local, remote, size)
                        output.write(frame, 0, HEADER_BYTES + size)
                        output.flush()
                    }
                }
                WRITE -> {
                    into.write(message.payload)
                    if (into.size() > MAX_OUTPUT_BYTES) {
                        write(CLOSE, local, remote, NOTHING)
                        throw IOException("it answered with more than ${MAX_OUTPUT_BYTES / 1024 / 1024} MB")
                    }
                    write(OKAY, local, message.arg0, NOTHING)
                }
                CLOSE -> {
                    if (remote == 0) {
                        throw IOException("the phone's debugging service refused \"${service.substringBefore(':')}\"")
                    }
                    write(CLOSE, local, remote, NOTHING)
                    return
                }
            }
        }
    }

    private fun readFully(input: InputStream, into: ByteArray, offset: Int, count: Int) {
        var read = 0
        while (read < count) {
            val got = input.read(into, offset + read, count - read)
            if (got < 0) {
                throw EOFException()
            }
            read += got
        }
    }

    private fun write(command: Int, arg0: Int, arg1: Int, payload: ByteArray) {
        output.write(frame(command, arg0, arg1, payload))
        output.flush()
    }

    private fun read(deadline: Long): Message {
        val left = (deadline - System.nanoTime()) / 1_000_000
        if (left <= 0) {
            throw SocketTimeoutException("it took too long")
        }
        socket.soTimeout = left.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        return read(input)
    }

    override fun close() {
        // The socket alone: a polite TLS goodbye waits for an answer nobody needs.
        runCatching { socket.close() }
    }

    companion object {
        private const val CONNECT = 0x4e584e43
        private const val STARTTLS = 0x534c5453
        private const val OPEN = 0x4e45504f
        private const val OKAY = 0x59414b4f
        private const val WRITE = 0x45545257
        private const val CLOSE = 0x45534c43

        private const val PROTOCOL = 0x01000001
        private const val TLS_PROTOCOL = 0x01000000
        private const val MAX_PAYLOAD_BYTES = 1024 * 1024
        private const val HEADER_BYTES = 24
        private const val MAX_OUTPUT_BYTES = 8 * 1024 * 1024
        private const val CONNECT_MS = 10_000
        private val NOTHING = ByteArray(0)

        /** Connects to the daemon on this phone's [port]. Throws [AdbNotPaired] when it does not know [identity]. */
        fun open(port: Int, identity: AdbIdentity): AdbConnection {
            val socket = Socket()
            try {
                socket.connect(InetSocketAddress(InetAddress.getLoopbackAddress(), port), CONNECT_MS)
                socket.soTimeout = CONNECT_MS
                socket.tcpNoDelay = true
                val plain = DataInputStream(socket.getInputStream())
                val raw = socket.getOutputStream()
                raw.write(frame(CONNECT, PROTOCOL, MAX_PAYLOAD_BYTES, "host::features=shell_v2,cmd".toByteArray(Charsets.US_ASCII)))
                if (read(plain).command != STARTTLS) {
                    throw IOException("the phone's debugging service did not offer an encrypted connection")
                }
                raw.write(frame(STARTTLS, TLS_PROTOCOL, 0, NOTHING))
                return try {
                    val tls = AdbTls(plain, raw, identity)
                    val connection = AdbConnection(socket, DataInputStream(tls.input), tls.output)
                    // The daemon judges the key after our side of the handshake is done, so a refusal is met here.
                    val hello = read(connection.input)
                    if (hello.command != CONNECT) {
                        throw IOException("the phone's debugging service answered the connection with something else")
                    }
                    connection.maxPayload = hello.arg1.coerceIn(4096, MAX_PAYLOAD_BYTES)
                    connection
                } catch (error: TlsFatalAlertReceived) {
                    throw AdbNotPaired()
                } catch (error: EOFException) {
                    throw AdbNotPaired()
                }
            } catch (error: IOException) {
                runCatching { socket.close() }
                throw if (error is TlsFatalAlert) IOException("the encrypted connection failed: ${error.message}", error) else error
            }
        }

        private fun writeIntLE(into: ByteArray, at: Int, value: Int) {
            into[at] = value.toByte()
            into[at + 1] = (value ushr 8).toByte()
            into[at + 2] = (value ushr 16).toByte()
            into[at + 3] = (value ushr 24).toByte()
        }

        private fun readIntLE(from: ByteArray, at: Int): Int =
            (from[at].toInt() and 0xff) or
                ((from[at + 1].toInt() and 0xff) shl 8) or
                ((from[at + 2].toInt() and 0xff) shl 16) or
                ((from[at + 3].toInt() and 0xff) shl 24)

        private fun writeHeader(into: ByteArray, command: Int, arg0: Int, arg1: Int, size: Int) {
            var sum = 0
            val end = HEADER_BYTES + size
            for (i in HEADER_BYTES until end) {
                sum += into[i].toInt() and 0xff
            }
            writeIntLE(into, 0, command)
            writeIntLE(into, 4, arg0)
            writeIntLE(into, 8, arg1)
            writeIntLE(into, 12, size)
            writeIntLE(into, 16, sum)
            writeIntLE(into, 20, command.inv())
        }

        private fun frame(command: Int, arg0: Int, arg1: Int, payload: ByteArray): ByteArray {
            val out = ByteArray(HEADER_BYTES + payload.size)
            payload.copyInto(out, HEADER_BYTES)
            writeHeader(out, command, arg0, arg1, payload.size)
            return out
        }

        private fun read(input: DataInputStream): Message {
            val header = ByteArray(HEADER_BYTES).also(input::readFully)
            val command = readIntLE(header, 0)
            val arg0 = readIntLE(header, 4)
            val arg1 = readIntLE(header, 8)
            val size = readIntLE(header, 12)
            if (readIntLE(header, 20) != command.inv() || size !in 0..MAX_PAYLOAD_BYTES) {
                throw IOException("the phone's debugging service sent something that is not adb")
            }
            return Message(command, arg0, arg1, ByteArray(size).also(input::readFully))
        }

        /** A shell's packets apart: a stream's number, a length, and that much of it; the exit code is a stream of its own. */
        fun shellResult(packets: ByteArray): ShellResult {
            val stdout = ByteArrayOutputStream(minOf(packets.size, 64 * 1024))
            val stderr = ByteArrayOutputStream()
            var exit = -1
            var pos = 0
            val end = packets.size
            while (end - pos >= 5) {
                val stream = packets[pos].toInt()
                val rawLen = readIntLE(packets, pos + 1)
                pos += 5
                val len = rawLen.coerceIn(0, end - pos)
                when (stream) {
                    1 -> stdout.write(packets, pos, len)
                    2 -> stderr.write(packets, pos, len)
                    3 -> if (exit < 0 && len > 0) exit = packets[pos].toInt() and 0xff
                }
                pos += len
            }
            if (exit < 0) {
                throw IOException("the command was cut off before it ended")
            }
            return ShellResult(exit, stdout.toString(Charsets.UTF_8.name()), stderr.toString(Charsets.UTF_8.name()))
        }

        /** [word] as one word of a shell command, whatever is in it. */
        fun quoted(word: String): String = "'" + word.replace("'", "'\\''") + "'"
    }
}
