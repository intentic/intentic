package dev.intentic.device

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import dev.intentic.device.link.ConnectionService
import dev.intentic.device.link.LinkState
import dev.intentic.device.platform.DeviceFacts
import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.store.LinkMode
import dev.intentic.device.ui.MainActivity
import dev.intentic.device.ui.PairActivity

/**
 * What an app carrying this library calls: once as its process starts, then from its own push service and screens.
 * Everything else (the services, receivers, tile, screens and autofill this library declares) runs by itself.
 */
object IntenticDevice {
    /** Hands over the app and what it says about itself. Builds nothing: each part is made when first needed. */
    fun install(app: Application, host: DeviceHost) = Graph.install(app, host)

    /**
     * The app came to the front, whichever of its screens: a paired phone dials in and lets go after five quiet minutes, as
     * "On demand" promises. Nothing is built on a phone that was never paired, and the token is opened off the main thread,
     * where the Keystore's first unwrap would hold the app's first frame.
     */
    fun opened(context: Context) {
        if (Graph.pairings.held()) {
            val app = context.applicationContext
            Thread({ Graph.connect(app) }, "phone-opened").start()
        }
    }

    /** A `kind: "wake"` push from the sandbox: dial in, a call waits. Nothing shows and nothing happens when unpaired. */
    fun woken(context: Context) {
        if (Graph.pairings.get() == null) {
            return
        }
        Graph.log.event("The sandbox woke the phone")
        Graph.awake.hold(WOKEN_AWAKE_MS)
        ConnectionService.start(context)
    }

    /**
     * The pairing screen for a pairing link or code the app came across (the phone card's "Open on this phone"), or null
     * when [link] is not one this phone pairs with. A watch's link is not: only Intentic Device sends it on to a watch.
     */
    fun pairing(context: Context, link: String): Intent? {
        if (PhoneWire.parsePairingCode(link) == null || (Graph.host.wear == null && PhoneWire.isWatchLink(link))) {
            return null
        }
        return Intent(context, PairActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            .setData(Uri.parse(link.trim()))
    }

    /** The phone's own screen: pairing, the pause switch, what the agent may reach, what it did. */
    fun settings(context: Context): Intent = Intent(context, MainActivity::class.java)

    /** Where the phone stands, for a row that says it in a word: cheap on the main thread, and builds no link that is not up. */
    fun status(): Status {
        if (!Graph.pairings.held()) {
            return Status.UNPAIRED
        }
        if (Graph.settings.paused) {
            return Status.PAUSED
        }
        return when (if (Graph.linkBuilt) Graph.link.state else LinkState.IDLE) {
            LinkState.CONNECTED -> Status.CONNECTED
            LinkState.CONNECTING, LinkState.WAITING -> Status.CONNECTING
            else -> if (Graph.settings.mode == LinkMode.STAY) Status.CONNECTING else Status.ASLEEP
        }
    }

    /**
     * Who manages this phone, or null while nobody does. On a managed phone the app keeps working for the manager: its user
     * can neither sign out of what it serves nor stop the agent.
     */
    fun managedBy(): String? = Graph.managedBy()

    /** This phone as a person names it, for the card a sandbox makes for it: "Google Pixel 8". */
    fun phoneName(): String = DeviceFacts.name(Graph.form)

    /** Told on the main thread whenever [status] or anything the phone's screens show may have changed. */
    fun observe(listener: () -> Unit): () -> Unit {
        Graph.changes.add(listener)
        return { Graph.changes.remove(listener) }
    }

    /** The sandboxes the app knows changed, or their names did: the phone's screens say the one it is paired with ([DeviceHost.sandboxName]). */
    fun sandboxesChanged() = Graph.changes.fire()

    enum class Status {
        /** No sandbox holds this phone. */
        UNPAIRED,

        /** Paired, and every call is refused until the person resumes. */
        PAUSED,

        /** The link is up. */
        CONNECTED,

        /** Dialling, or waiting to dial again. */
        CONNECTING,

        /** Paired and on demand: the sandbox wakes it when a call needs it. */
        ASLEEP,
    }

    private const val WOKEN_AWAKE_MS = 30_000L
}
