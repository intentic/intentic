package dev.intentic.device.remote

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Base64

/** What netd and the sandbox's daemon ask on one stream: a request line, headers (by lower-case name) and a short body. */
class HttpRequest(val method: String, val path: String, val query: Map<String, String>, private val headers: Map<String, String>) {
    fun header(name: String): String? = headers[name]

    private fun lists(name: String, word: String): Boolean = header(name)?.split(',')?.any { it.trim().equals(word, ignoreCase = true) } == true

    /** The `sec-websocket-accept` this request's WebSocket handshake is answered with, or null when it is not one. */
    fun handshake(): String? {
        if (method != "GET" || !lists("connection", "upgrade") || !lists("upgrade", "websocket") || header("sec-websocket-version") != "13") {
            return null
        }
        val key = header("sec-websocket-key") ?: return null
        return Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + WEBSOCKET_GUID).toByteArray()))
    }

    companion object {
        private const val WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val MOST_HEAD = 16 * 1024
        private const val MOST_BODY = 64 * 1024

        /** The next request on [input], or null where the far end hung up between two of them. */
        fun read(input: InputStream): HttpRequest? {
            val lines = head(input) ?: return null
            val asked = lines.first().split(' ')
            if (asked.size != 3 || !asked[2].startsWith("HTTP/1.")) {
                throw IOException("not an HTTP request")
            }
            val headers = lines.drop(1).associate { line ->
                val colon = line.indexOf(':')
                if (colon <= 0) {
                    throw IOException("not an HTTP header")
                }
                line.substring(0, colon).lowercase() to line.substring(colon + 1).trim()
            }
            skipBody(input, headers)
            val target = asked[1]
            return HttpRequest(asked[0], target.substringBefore('?'), parameters(target.substringAfter('?', "")), headers)
        }

        private fun head(input: InputStream): List<String>? {
            val bytes = ByteArrayOutputStream()
            var ended = 0
            while (ended < 4) {
                val next = input.read()
                if (next < 0) {
                    if (bytes.size() == 0) return null
                    throw IOException("the request was cut short")
                }
                bytes.write(next)
                if (bytes.size() > MOST_HEAD) {
                    throw IOException("the request's head is too long")
                }
                ended = if (next == (if (ended % 2 == 0) '\r' else '\n').code) ended + 1 else if (next == '\r'.code) 1 else 0
            }
            return bytes.toString(Charsets.UTF_8.name()).removeSuffix("\r\n\r\n").split("\r\n")
        }

        // Nothing the phone answers reads a body; one that came is passed over so the next request starts where it should.
        private fun skipBody(input: InputStream, headers: Map<String, String>) {
            var left = headers["content-length"]?.toIntOrNull() ?: 0
            if (left !in 0..MOST_BODY || headers.containsKey("transfer-encoding")) {
                throw IOException("the phone takes no body like that")
            }
            val dropped = ByteArray(4096)
            while (left > 0) {
                val read = input.read(dropped, 0, minOf(left, dropped.size))
                if (read < 0) {
                    throw IOException("the request was cut short")
                }
                left -= read
            }
        }

        private fun parameters(query: String): Map<String, String> =
            query.split('&').filter { it.isNotEmpty() }.associate { decode(it.substringBefore('=')) to decode(it.substringAfter('=', "")) }

        private fun decode(text: String): String =
            try {
                URLDecoder.decode(text, Charsets.UTF_8.name())
            } catch (ignored: IllegalArgumentException) {
                text
            }
    }
}

/** The answers the phone gives. */
object HttpAnswer {
    fun json(output: OutputStream, status: Int, body: JSONObject) {
        val bytes = body.toString().toByteArray()
        output.write("HTTP/1.1 $status ${reason(status)}\r\ncontent-type: application/json\r\ncontent-length: ${bytes.size}\r\n\r\n".toByteArray() + bytes)
    }

    fun refuse(output: OutputStream, status: Int, why: String) = json(output, status, JSONObject().put("error", why))

    fun webSocket(output: OutputStream, accept: String) =
        output.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-accept: $accept\r\n\r\n".toByteArray())

    private fun reason(status: Int): String =
        when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            else -> "Error"
        }
}
