package dev.intentic.app

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Looks
import dev.intentic.device.Graph
import dev.intentic.device.IntenticDevice
import dev.intentic.device.policy.Switch
import dev.intentic.device.store.AccessRequest
import dev.intentic.device.store.AllowedApp
import dev.intentic.device.store.AppMode
import dev.intentic.device.store.Pairing
import org.json.JSONObject

/**
 * Preview builds only. Agent on this phone, as if a sandbox held it: nothing is reached, so the link only tries.
 * `adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewPhone --es state <state>`: `unpaired`, `new`
 * (connected once never, so no switches yet), `half` (the sandbox allows most of it, this phone nothing), `asks` (an app
 * is asked for), `full`, `paused`, `pair` (a pairing link opened) or `another` (one for a second sandbox). `--es theme` as
 * in PreviewBoard. It writes this build's own pairing and grants; `unpaired` takes them back.
 */
class PreviewPhone : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        intent.getStringExtra("theme")?.let { Looks.choose(it, null) }
        val state = intent.getStringExtra("state") ?: "full"
        // After the core's own first words, which would otherwise come after the sandboxes named here.
        CoreStart.then {
            Handler(Looper.getMainLooper()).postDelayed({
                AppState.apply(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(row("acme-shop"), row("website")), open = "acme-shop")))
                show(state)
            }, SETTLE_MS)
        }
    }

    private fun show(state: String) {
        Graph.unpair(null)
        Graph.log.clear()
        Graph.settings.paused = state == "paused"
        val pairs = state == "pair" || state == "another"
        if (state != "unpaired" && state != "pair") Graph.pair(Pairing(address("acme-shop"), "android", "preview"))
        if (state !in setOf("unpaired", "pair", "new")) sandboxSays(if (state == "half") Switch.entries - Switch.WRITE else Switch.entries)
        if (state in setOf("asks", "full", "paused", "another")) grants()
        if (state == "asks") Graph.requests.add(AccessRequest("com.android.deskclock", "Clock", AppMode.ACT, "To set the alarm you asked for at 7:00.", System.currentTimeMillis()))
        val code = JSONObject().put("url", address("website")).put("token", "one-time").toString()
        val link = "https://intentic.dev/phone/pair#ixp1_" + Base64.encodeToString(code.toByteArray(), Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        startActivity(requireNotNull(if (pairs) IntenticDevice.pairing(this, link) else IntenticDevice.settings(this)))
        finish()
    }

    private fun sandboxSays(on: List<Switch>) {
        val scopes = JSONObject().put("confirm", "sensitive")
        Switch.entries.forEach { scopes.put(it.key, if (it in on) "on" else "off") }
        Graph.scopes.update(scopes)
    }

    private fun grants() {
        Graph.folders.add("Invoices", "content://preview/invoices", writable = true)
        Graph.folders.add("Camera", "content://preview/camera", writable = false)
        Graph.allowList.put(AllowedApp("com.android.calendar", "Calendar", AppMode.ACT, sensitive = false))
        Graph.allowList.put(AllowedApp("com.example.bank", "Bank", AppMode.ACT, sensitive = true))
        Graph.allowList.put(AllowedApp("com.example.mail", "Mail", AppMode.READ, sensitive = false))
        Graph.log.record("read_file", JSONObject().put("folder", "Invoices").put("path", "2026/12.pdf"), "ok")
        Graph.log.record("ui_act", JSONObject().put("app", "Calendar").put("action", "tap"), "ok")
        Graph.log.event("The owner allowed the agent to act in Calendar")
    }

    private companion object {
        const val SETTLE_MS = 300L

        fun host(name: String) = "$name.example"

        fun address(name: String) = "https://${host(name)}"

        fun row(name: String) = SandboxRow(id = name, name = name, role = "owner", asleep = false, placement = Placement.Own, host = host(name), shared = false, unfinished = false)
    }
}
