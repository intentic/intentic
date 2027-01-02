package dev.intentic.device.remote

import org.json.JSONObject

/** The picture as `hello` names it: its size, how many of its pixels go to one CSS pixel, and the codec string of its stream. */
data class Shape(val width: Int, val height: Int, val scale: Double, val codec: String, /** A few stills a second, not live. */ val stills: Boolean = false)

/** Why there is no picture to send now. */
enum class Standby(val cause: String) {
    SCREEN_OFF("screen-off"),
    APPROVAL("approval"),
}

/**
 * The media socket, as the sandbox defines it for every screen it shows (_sandbox/netd/crates/browser-wire/src/media.blood):
 * pictures as binary messages behind a fixed header, everything else as JSON text. Only what a phone says is here.
 */
object MediaWire {
    const val HEADER = 16

    /** `MEDIA_CLOSE_CODES`: the viewer asks for a fresh token before it dials again. */
    const val CLOSE_DROPPED = 4001
    const val CLOSE_EXPIRED = 4002

    /** `MEDIA_TOKEN_GRACE_SECONDS`. */
    const val TOKEN_GRACE_MS = 600_000L

    private const val VIDEO: Byte = 1
    private const val KEY: Byte = 1

    fun video(key: Boolean, id: Int, capturedMs: Int): ByteArray =
        byteArrayOf(
            VIDEO,
            if (key) KEY else 0,
            (id ushr 24).toByte(),
            (id ushr 16).toByte(),
            (id ushr 8).toByte(),
            id.toByte(),
            (capturedMs ushr 24).toByte(),
            (capturedMs ushr 16).toByte(),
            (capturedMs ushr 8).toByte(),
            capturedMs.toByte(),
            0,
            0,
            0,
            1,
            0,
            0,
        )

    fun hello(shape: Shape, readOnly: Boolean): String {
        val hello = JSONObject().put("type", "hello").put("width", shape.width).put("height", shape.height)
            .put("scale", shape.scale).put("codec", shape.codec).put("readOnly", readOnly)
        return (if (shape.stills) hello.put("stills", true) else hello).toString()
    }

    fun standby(why: Standby): String = JSONObject().put("type", "standby").put("cause", why.cause).toString()

    fun pong(t: Double): String = JSONObject().put("type", "pong").put("t", t).toString()

    fun clipboard(text: String): String = JSONObject().put("type", "clipboard").put("content", JSONObject().put("text", text)).toString()

    fun stats(rttMs: Double, targetKbps: Int, fps: Double, queueMs: Double): String =
        JSONObject().put("type", "stats").put("rttMs", rttMs).put("targetKbps", targetKbps).put("fps", fps).put("queueMs", queueMs).toString()
}
