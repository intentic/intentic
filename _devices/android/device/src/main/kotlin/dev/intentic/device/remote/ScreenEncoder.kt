package dev.intentic.device.remote

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.view.Surface
import java.io.IOException
import java.nio.ByteBuffer

/** What the screen is encoded in. [H264] is the phone's chip at work, which costs its battery least. */
internal enum class ScreenCodec(val mime: String) {
    H264(MediaFormat.MIMETYPE_VIDEO_AVC),

    /** For a browser that carries no licensed codec. Few chips encode it, so mostly the processor does. */
    VP9(MediaFormat.MIMETYPE_VIDEO_VP9),
}

/**
 * The phone's own encoder of [kind]: what is drawn on [surface] comes out as pictures, H.264 in Annex B form with each
 * keyframe carrying the parameter sets a decoder starts from. Everything it tells comes on [handler]'s thread.
 */
internal class ScreenEncoder(
    private val kind: ScreenCodec,
    val width: Int,
    val height: Int,
    bitsPerSecond: Int,
    handler: Handler,
    private val listener: Listener,
) {
    interface Listener {
        /** The stream's codec string, before its first picture. */
        fun began(codec: String)

        fun encoded(picture: Picture)

        fun broke(why: Exception)
    }

    private val codec: MediaCodec = try {
        MediaCodec.createEncoderByType(kind.mime)
    } catch (error: IllegalArgumentException) {
        throw IOException("this phone encodes no $kind", error)
    }
    private var parameterSets = ByteArray(0)
    private var closed = false

    /** What to draw the screen on. */
    val surface: Surface

    init {
        try {
            codec.setCallback(Output(), handler)
            codec.configure(format(bitsPerSecond), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            surface = codec.createInputSurface()
            codec.start()
        } catch (error: RuntimeException) {
            codec.release()
            throw IOException("this phone cannot encode $width by $height", error)
        }
    }

    fun keyframe() = set(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)

    fun aimFor(bitsPerSecond: Int) = set(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bitsPerSecond)

    fun close() {
        closed = true
        try {
            codec.stop()
        } catch (ignored: IllegalStateException) {
            // It broke first; releasing it is what is left to do.
        }
        codec.release()
        surface.release()
    }

    private fun set(parameter: String, value: Int) {
        if (!closed) {
            try {
                codec.setParameters(Bundle().apply { putInt(parameter, value) })
            } catch (ignored: IllegalStateException) {
                // It broke, which its callback says.
            }
        }
    }

    private fun format(bitsPerSecond: Int): MediaFormat =
        MediaFormat.createVideoFormat(kind.mime, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitsPerSecond)
            setInteger(MediaFormat.KEY_FRAME_RATE, 60)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, KEYFRAME_EVERY_S)
            // A screen that stopped changing is encoded a few times more, which sharpens what the last change left rough.
            setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, SETTLE_US)
            setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
            setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709)
            setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO)
            setInteger(MediaFormat.KEY_PRIORITY, 0)
            setInteger(MediaFormat.KEY_LATENCY, 1)
            if (Build.VERSION.SDK_INT >= 29) {
                setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            }
        }

    private inner class Output : MediaCodec.Callback() {
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) = Unit

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
            // A VP9 keyframe says all a decoder needs.
            if (kind == ScreenCodec.VP9) {
                return if (closed) Unit else listener.began(VP9)
            }
            val sets = listOfNotNull(format.getByteBuffer("csd-0"), format.getByteBuffer("csd-1")).map(::bytesOf)
            if (closed || sets.isEmpty()) {
                return
            }
            parameterSets = sets.reduce(ByteArray::plus)
            listener.began(AnnexB.codecOf(parameterSets) ?: return listener.broke(IOException("the encoder named no profile")))
        }

        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
            if (closed) {
                return
            }
            // The parameter sets alone, which the format above already carried.
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && info.size > 0) {
                val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
                val picture = codec.getOutputBuffer(index)?.let { buffer ->
                    buffer.position(info.offset).limit(info.offset + info.size)
                    val bare = kind == ScreenCodec.H264 && key && parameterSets.isNotEmpty() && !AnnexB.startsWithParameters(buffer)
                    val remaining = buffer.remaining()
                    if (bare) {
                        ByteArray(parameterSets.size + remaining).also { out ->
                            parameterSets.copyInto(out)
                            buffer.get(out, parameterSets.size, remaining)
                        }
                    } else {
                        ByteArray(remaining).also { buffer.get(it) }
                    }
                }
                if (picture != null) {
                    listener.encoded(Picture(picture, key))
                }
            }
            codec.releaseOutputBuffer(index, false)
        }

        override fun onError(codec: MediaCodec, error: MediaCodec.CodecException) {
            if (!closed) {
                listener.broke(error)
            }
        }
    }

    private fun bytesOf(buffer: ByteBuffer): ByteArray = ByteArray(buffer.remaining()).also { buffer.duplicate().get(it) }

    private companion object {
        const val KEYFRAME_EVERY_S = 10
        const val SETTLE_US = 100_000L

        /** Profile 0, 8 bits, at the level of the largest picture sent. */
        const val VP9 = "vp09.00.51.08"
    }
}

/** What is read of an H.264 stream in Annex B form: NAL units, each after a start code. */
internal object AnnexB {
    private const val SEQUENCE_PARAMETERS = 7
    private const val HEX = "0123456789abcdef"

    /** `avc1.PPCCLL`, the profile, constraints and level of the sequence parameters in [stream], or null without any. */
    fun codecOf(stream: ByteArray): String? {
        val at = unit(stream, SEQUENCE_PARAMETERS) ?: return null
        if (at + 3 >= stream.size) return null
        val chars = CharArray(11)
        chars[0] = 'a'; chars[1] = 'v'; chars[2] = 'c'; chars[3] = '1'; chars[4] = '.'
        for (i in 0..2) {
            val b = stream[at + 1 + i].toInt() and 0xff
            chars[5 + i * 2] = HEX[b ushr 4]
            chars[6 + i * 2] = HEX[b and 0x0f]
        }
        return String(chars)
    }

    fun startsWithParameters(stream: ByteArray): Boolean = unit(stream, SEQUENCE_PARAMETERS, most = 1) != null

    /** Checks the first NAL unit directly in [buffer] without copying or moving its position. */
    fun startsWithParameters(buffer: ByteBuffer): Boolean {
        val limit = buffer.limit() - 3
        for (at in buffer.position() until limit) {
            if (buffer.get(at).toInt() == 0 && buffer.get(at + 1).toInt() == 0 && buffer.get(at + 2).toInt() == 1) {
                return buffer.get(at + 3).toInt() and 0x1f == SEQUENCE_PARAMETERS
            }
        }
        return false
    }

    /** Where the first unit of [type] starts, looking at no more than [most] units. */
    private fun unit(stream: ByteArray, type: Int, most: Int = Int.MAX_VALUE): Int? {
        var seen = 0
        for (at in 0 until stream.size - 3) {
            if (stream[at].toInt() == 0 && stream[at + 1].toInt() == 0 && stream[at + 2].toInt() == 1) {
                if (stream[at + 3].toInt() and 0x1f == type) return at + 3
                seen += 1
                if (seen >= most) return null
            }
        }
        return null
    }
}
