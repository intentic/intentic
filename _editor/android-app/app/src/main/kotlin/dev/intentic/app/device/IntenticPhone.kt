package dev.intentic.app.device

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.push.PushSupport
import dev.intentic.app.state.AppState
import dev.intentic.app.web.WebActivity
import dev.intentic.device.DeviceControl
import dev.intentic.device.DeviceHost
import dev.intentic.device.store.Pairing
import dev.intentic.device.ui.Look

/**
 * This phone as a sandbox's tool, from this app: the `:device` library Intentic Device is built on
 * (`_devices/android/device`), so pairing, the gate, the tools, the pause switch and Passwords are the same code in both
 * apps. What this app tells it is who it is, how it draws ([PhoneLook]), which
 * sandboxes it knows, and what its flavor adds ([Distribution]). From the store it carries no
 * accessibility service, no rules and no updater (Google Play's rules): the agent reads the screen through the screen
 * sharing the person approves, and touches nothing. Downloaded from intentic.dev it carries all of it, as Intentic
 * Device does. The sandbox wakes it through this app's own Firebase Messaging, whose `kind: "wake"` messages
 * NotifyService hands over.
 */
class IntenticPhone(private val app: Application) : DeviceHost {
    override val appName: String get() = app.getString(R.string.app_name)

    // The screen opens from More's row of this name.
    override val screenTitle: String get() = app.getString(R.string.shell_mobile_menu_agent_on_phone)

    override val look: Look = PhoneLook

    override val version: String = BuildConfig.VERSION_NAME

    override val build: String = Distribution.BUILD

    override val control: DeviceControl = Distribution.control

    override val updateManifest: String? = Distribution.updateManifest

    override fun wakeToken(): String? = PushSupport.wakeToken()

    override fun sandboxName(url: String): String? = sandbox(url)?.name

    // Its row on Connections, open: the switches this phone's screen can only show.
    override fun sandboxCard(context: Context, pairing: Pairing): Intent? =
        sandbox(pairing.sandboxUrl)?.let { row ->
            WebActivity.intent(context, WebActivity.onSandbox("/capabilities/android?edit=${Uri.encode(pairing.id)}", row.id), row.name)
        }

    override fun doors(context: Context): List<DeviceHost.Door> {
        val snapshot = AppState.snapshot
        // One whose setup was never finished has nothing to connect to.
        return snapshot.sandboxes.filter { !it.unfinished }.sortedByDescending { it.id == snapshot.open }.map { row ->
            DeviceHost.Door(row.name, WebActivity.intent(context, WebActivity.onSandbox(PhoneDoor.connecting(), row.id), app.getString(R.string.shell_mobile_menu_agent_on_phone)))
        }
    }

    // By the address alone: a pairing link says whose it is, and must not be shown under the name of a sandbox of theirs.
    private fun sandbox(url: String): SandboxRow? {
        val host = Uri.parse(url).host?.lowercase() ?: return null
        return AppState.snapshot.sandboxes.firstOrNull { it.host?.lowercase() == host }
    }
}
