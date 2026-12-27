package dev.intentic.device.remote

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

/** The uplink's WebSocket over OkHttp. netd pings down every uplink; the phone pings too, so a network that went away ends it. */
class OkHttpUplinks(client: OkHttpClient) : UplinkSockets {
    private val client = client.newBuilder().pingInterval(20, TimeUnit.SECONDS).build()

    override fun open(url: String, headers: Map<String, String>, listener: UplinkListener): UplinkSocket {
        val request = Request.Builder().url(url).apply { headers.forEach { (name, value) -> header(name, value) } }.build()
        return Socket(
            client.newWebSocket(
                request,
                object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) = listener.onOpen(Socket(webSocket))

                    override fun onMessage(webSocket: WebSocket, bytes: ByteString) = listener.onMessage(bytes.toByteArray())

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(NORMAL, null)
                        listener.onEnded(code)
                    }

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = listener.onEnded(response?.code?.takeIf { it >= 400 })
                },
            ),
        )
    }

    private class Socket(private val socket: WebSocket) : UplinkSocket {
        override fun send(message: ByteArray): Boolean = socket.send(message.toByteString())

        override fun close() {
            // A polite close, and nothing waited for: the far end may be gone.
            socket.close(NORMAL, null)
            socket.cancel()
        }
    }

    private companion object {
        const val NORMAL = 1000
    }
}
