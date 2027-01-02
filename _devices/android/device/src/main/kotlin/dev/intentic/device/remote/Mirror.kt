package dev.intentic.device.remote

import org.json.JSONException
import org.json.JSONObject
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.Executor
import kotlin.math.max

/** What a viewer shows the picture in: its own pixels, [scale] of them to one CSS pixel. */
class Box(val width: Int, val height: Int, val scale: Double)

/**
 * The phone's screen as live pictures. Told to start with the first person who can see one, and to stop after the last.
 * Nothing here waits: what it has to say comes to the [Audience] later, on a thread of its own.
 */
interface LiveScreen {
    fun start(to: Audience)

    fun stop()

    /** The largest box anybody shows it in. */
    fun fit(box: Box)

    /** Whether somebody watching plays no H.264, so that everybody is sent VP9, which every browser plays. */
    fun withoutH264(asked: Boolean)

    /** Somebody cannot go on without a keyframe. */
    fun keyframe()

    /** Somebody's link did not keep up with the pictures. */
    fun slower()

    /** What the encoder aims for now, in bits a second. */
    fun rate(): Int
}

/** Whom [LiveScreen] shows the pictures to, from whatever thread it has. */
interface Audience {
    fun shape(shape: Shape)

    fun picture(picture: Picture)

    fun standby(why: Standby)
}

/** The phone as the sandbox's people may see and use it now. */
class Allowed(val view: Boolean, val control: Boolean)

/** The screen's size in its own pixels, as it is turned now. */
class Extent(val width: Int, val height: Int)

/**
 * What answers at the phone's end of its uplink, in the routes a computer's intentic-remoted answers there: `/health`,
 * `/info` and `/viewers/drop` for the sandbox's daemon, and `/media/<session>` for a person's viewer, whose socket netd
 * carried here from the editor. The phone has one screen, so there is one session.
 */
class Mirror(
    private val screen: LiveScreen,
    private val hands: RemoteHands,
    private val allowed: () -> Allowed,
    private val extent: () -> Extent,
    private val info: () -> JSONObject,
    private val writers: Executor,
    private val now: () -> Long = System::currentTimeMillis,
    /** How many people are watching, each time that changes. */
    private val watching: (Int) -> Unit = {},
) : Audience {
    private val lock = Any()
    private val viewers = LinkedHashSet<Viewer>()

    @Volatile
    private var viewerSnapshot: List<Viewer> = emptyList()
    private var tokens: MediaTokens? = null
    private var droppedAll = 0L
    private var droppedDrivers = 0L
    private var shape: Shape? = null
    private var standby: Standby? = null
    private var showing = false

    /** The key the sandbox signs this phone's viewer tokens with. */
    fun open(mediaKey: String) = synchronized(lock) { tokens = MediaTokens(mediaKey) }

    /** One connection down the uplink, answered until it closes. */
    fun serve(input: InputStream, output: OutputStream) {
        while (true) {
            val request = HttpRequest.read(input) ?: return
            val name = request.path.removePrefix("/")
            when {
                request.method == "GET" && name == "health" -> HttpAnswer.json(output, 200, JSONObject().put("ok", true).put("version", info().getString("version")))
                request.method == "GET" && name == "info" -> HttpAnswer.json(output, 200, info())
                request.method == "POST" && name == "viewers/drop" ->
                    HttpAnswer.json(output, 200, JSONObject().put("dropped", drop(driversOnly = request.query["read_write"] == "1")))
                name.startsWith(MEDIA) -> return media(request, name, input, output)
                else -> HttpAnswer.refuse(output, 404, "a phone answers nothing there")
            }
        }
    }

    /** Closes the viewers, or only those that may touch, and refuses the tokens minted before now. How many there were. */
    fun drop(driversOnly: Boolean): Int {
        val leaving = synchronized(lock) {
            if (driversOnly) droppedDrivers = now() else droppedAll = now()
            viewers.filter { !driversOnly || !it.watchesOnly }
        }
        leaving.forEach(::dismiss)
        return leaving.size
    }

    /** Whether a touch counts may have changed, by a switch or by the touch service: whoever that is true of hears it. */
    fun allowedChanged() = synchronized(lock) {
        attend()
        val held = shape ?: return
        val told = viewers.filter { it.drove != drives(it) }
        told.forEach { greet(it, held) }
        if (told.isNotEmpty()) {
            screen.keyframe()
        }
    }

    override fun shape(shape: Shape) = synchronized(lock) {
        this.shape = shape
        standby = null
        viewers.forEach { greet(it, shape) }
    }

    override fun picture(picture: Picture) {
        for (viewer in viewerSnapshot) {
            viewer.show(picture)
        }
    }

    override fun standby(why: Standby) = synchronized(lock) {
        shape = null
        standby = why
        viewers.forEach { it.standby(MediaWire.standby(why)) }
    }

    private fun media(request: HttpRequest, subject: String, input: InputStream, output: OutputStream) {
        val accept = request.handshake() ?: return HttpAnswer.refuse(output, 400, "this address is a WebSocket's")
        val claims = try {
            admit(request.query["token"] ?: return HttpAnswer.refuse(output, 401, "a screen opens with ?token="), subject)
        } catch (refused: TokenRefused) {
            return HttpAnswer.refuse(output, 403, refused.message.orEmpty())
        }
        if (!allowed().view || subject != SUBJECT) {
            return HttpAnswer.refuse(output, 404, "this phone shows no such screen")
        }
        val socket = ServerWebSocket(input, output)
        val viewer = Viewer(socket, claims, request.query["h264"] != "0", now, screen::keyframe, screen::slower)
        val touch = ViewerInput(hands) { viewer.say(MediaWire.clipboard(it)) }
        join(viewer)
        try {
            HttpAnswer.webSocket(output, accept)
            writers.execute { viewer.write(screen::rate) }
            while (true) {
                val text = socket.read() ?: break
                if (viewer.left()) {
                    break
                }
                heard(viewer, touch, text)
            }
        } finally {
            if (!viewer.watchesOnly) {
                touch.release()
            }
            dismiss(viewer)
        }
    }

    private fun admit(token: String, subject: String): Claims {
        val (tokens, all, drivers) = synchronized(lock) { Triple(tokens, droppedAll, droppedDrivers) }
        val claims = (tokens ?: throw TokenRefused("nobody was let in yet")).check(token, subject, now())
        if (claims.iat < (if (claims.readOnly) all else max(all, drivers))) {
            throw TokenRefused("token was minted before the viewers were dropped")
        }
        return claims
    }

    private fun drives(viewer: Viewer): Boolean = !viewer.watchesOnly && allowed().control && hands.ready()

    private fun greet(viewer: Viewer, shape: Shape) {
        viewer.drove = drives(viewer)
        viewer.hello(MediaWire.hello(shape, readOnly = !viewer.drove))
    }

    private fun join(viewer: Viewer) {
        val count = synchronized(lock) {
            viewers += viewer
            viewerSnapshot = viewers.toList()
            val held = shape
            val why = standby
            if (held != null) {
                greet(viewer, held)
            } else if (why != null) {
                viewer.standby(MediaWire.standby(why))
            }
            viewers.size
        }
        attend()
        watching(count)
        suit()
        show()
        screen.keyframe()
    }

    private fun dismiss(viewer: Viewer) {
        viewer.leave(MediaWire.CLOSE_DROPPED, "")
        val count = synchronized(lock) {
            if (!viewers.remove(viewer)) {
                return
            }
            viewerSnapshot = viewers.toList()
            viewers.size
        }
        attend()
        fit()
        suit()
        show()
        watching(count)
    }

    private fun attend() = hands.attended(synchronized(lock) { viewers.any { !it.watchesOnly } } && allowed().control)

    /** The picture is as large as the largest view of it. */
    private fun fit() = synchronized(lock) { viewers.mapNotNull { it.box }.maxByOrNull { it.width.toLong() * it.height } }?.let(screen::fit)

    /** The pictures are in a codec everybody watching plays. */
    private fun suit() = screen.withoutH264(synchronized(lock) { viewers.any { !it.playsH264 } })

    /** The screen is only drawn while somebody has it in sight. */
    private fun show() = synchronized(lock) {
        val wanted = viewers.any { it.looking() }
        if (wanted == showing) {
            return
        }
        showing = wanted
        if (wanted) {
            screen.start(this)
        } else {
            screen.stop()
            shape = null
            standby = null
        }
    }

    private fun heard(viewer: Viewer, touch: ViewerInput, text: String) {
        try {
            val message = JSONObject(text)
            val type = message.getString("type")
            when (type) {
                "ack" -> viewer.answered(message.getInt("id"))
                "ping" -> viewer.say(MediaWire.pong(message.getDouble("t")))
                "keyframe" -> viewer.lost()
                "pause" -> {
                    viewer.hide()
                    show()
                }
                "resume" -> {
                    viewer.reveal()
                    show()
                }
                "resize" -> {
                    val scale = message.getDouble("scale")
                    viewer.box = Box((message.getInt("width") * scale).toInt(), (message.getInt("height") * scale).toInt(), scale)
                    fit()
                }
                "token" -> viewer.renew(admit(message.getString("token"), SUBJECT))
                else -> touched(viewer, touch, message, type)
            }
        } catch (ignored: JSONException) {
            // A message this phone cannot read asks nothing of it.
        } catch (ignored: TokenRefused) {
            // One that does not hold changes nothing: the socket runs out when its own token does.
        }
    }

    private fun touched(viewer: Viewer, touch: ViewerInput, message: JSONObject, type: String) {
        // Turning the screen on takes no touch service, and there is no picture to point at yet.
        if (!viewer.watchesOnly && allowed().control) {
            if (type == "mouse" || type == "scroll") {
                val phone = extent()
                val picture = synchronized(lock) { shape }
                touch.take(message, phone.width.toDouble() / (picture?.width ?: phone.width), phone.height.toDouble() / (picture?.height ?: phone.height))
            } else {
                touch.take(message, 1.0, 1.0)
            }
        }
    }

    companion object {
        /** The one session a phone has: its screen, by the id its only monitor goes under. */
        const val MONITOR = "0"
        private const val MEDIA = "media/"
        const val SUBJECT = "${MEDIA}screen-$MONITOR"
    }
}
