package dev.intentic.device.remote

import android.app.Application
import android.content.Context
import dev.intentic.device.DeviceControl
import dev.intentic.device.link.OkHttpSockets
import dev.intentic.device.link.Scheduler
import dev.intentic.device.platform.Awake
import dev.intentic.device.platform.ScreenMetrics
import dev.intentic.device.platform.ScreenSession
import dev.intentic.device.policy.Gate
import dev.intentic.device.policy.Scopes
import dev.intentic.device.policy.Switch
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executor

/** What a person's view of this phone needs of the rest of it. */
class RemoteParts(
    val app: Application,
    val name: String,
    val version: String,
    val control: DeviceControl,
    val sharing: ScreenSession,
    val awake: Awake,
    val scopes: () -> Scopes?,
    val paused: () -> Boolean,
    /** Whether the person at the phone would see that somebody watches. */
    val noticeVisible: () -> Boolean,
    val sandboxUrl: () -> String?,
    val askToShare: () -> Unit,
    /** Somebody still watches, so the link to the sandbox is wanted as well. */
    val keepLink: () -> Unit,
    /** Who watches changed. */
    val watchChanged: () -> Unit,
    val note: (String) -> Unit,
    val scheduler: Scheduler,
    val threads: Executor,
)

/**
 * This phone's screen, seen and used by a person in the sandbox's editor: the uplink ([RemoteAccess]), what answers on it
 * ([Mirror]) and the pictures ([AndroidLiveScreen]), put together. Built the first time the sandbox asks for it.
 *
 * It has two switches of its own on the phone's card, both off until the owner turns them on, and the agent's switches,
 * its allowed apps and its confirmations say nothing here: this is a person, and no tool of the agent's leads to it.
 */
class PhoneRemote(private val parts: RemoteParts) : RemoteDoor {
    private val hands = parts.control.hands()
    private val screen = AndroidLiveScreen(parts.app, parts.sharing, parts.control.stills(), parts.askToShare, parts.note)
    private val mirror = Mirror(screen, hands, ::allowed, ::extent, ::info, parts.threads, watching = ::watching)
    private val access = RemoteAccess(
        mirror, OkHttpUplinks(OkHttpSockets.client()), parts.scheduler, parts.threads, parts.sandboxUrl, ::refusal, ::info,
        stillWatched = {
            parts.awake.hold(AWAKE_MS)
            parts.keepLink()
        },
    )

    init {
        parts.sharing.onChange = {
            screen.changed()
            parts.watchChanged()
        }
    }

    @Volatile
    private var viewers = 0

    /** Whether anybody watches now. */
    val watched: Boolean get() = viewers > 0

    override fun start(params: JSONObject): JSONObject = access.start(params)

    override fun allowedChanged() = access.allowedChanged()

    /** Something on this phone changed that decides what a viewer gets: the pause, the touch service. */
    fun changed() {
        if (watched) {
            allowedChanged()
            screen.changed()
        }
    }

    /** The person at the phone sent everybody away. */
    fun stop() {
        parts.note("The owner stopped the view of this screen")
        access.end(holdOff = true)
    }

    private fun allowed(): Allowed {
        val may = if (parts.paused()) null else parts.scopes()
        return Allowed(may?.allows(Switch.REMOTE_VIEW) == true, may?.allows(Switch.REMOTE_CONTROL) == true)
    }

    private fun refusal(): String? {
        val scopes = parts.scopes()
        return when {
            parts.paused() -> "This phone is paused by the person using it."
            scopes == null -> Gate.NOT_GRANTED_YET
            !scopes.allows(Switch.REMOTE_VIEW) -> Gate.switchOff(Switch.REMOTE_VIEW)
            !parts.noticeVisible() -> "Android is hiding the Intentic app's notifications, so the person at the phone could not see that somebody watches. They are turned on in the app."
            else -> null
        }
    }

    private fun extent(): Extent = screen.currentExtent() ?: ScreenMetrics.size(parts.app).let { Extent(it.width, it.height) }

    /** What `remoteStart` and `/info` answer: the shape every device answers in, with the one screen a phone has. */
    private fun info(): JSONObject {
        val may = allowed()
        val size = extent()
        return JSONObject()
            .put("version", parts.version)
            .put("allow", JSONObject().put("view", may.view).put("control", may.control && hands.ready()).put("terminal", false))
            .put(
                "monitors",
                JSONArray().put(
                    JSONObject().put("id", Mirror.MONITOR).put("name", parts.name).put("x", 0).put("y", 0)
                        .put("width", size.width).put("height", size.height)
                        .put("scale", parts.app.resources.displayMetrics.density.toDouble()).put("primary", true),
                ),
            )
            .put("environments", JSONArray())
    }

    private fun watching(count: Int) {
        val before = viewers
        viewers = count
        access.watching(count)
        if ((before > 0) != (count > 0)) {
            parts.note(if (count > 0) "Somebody opened this screen in the sandbox's editor" else "Nobody watches this screen any more")
            parts.watchChanged()
        }
    }

    private companion object {
        /** Longer than the minute between two pulses, so the phone never dozes off between them. */
        const val AWAKE_MS = 90_000L
    }
}
