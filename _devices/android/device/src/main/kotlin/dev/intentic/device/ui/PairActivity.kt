package dev.intentic.device.ui

import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.device.DeviceHost
import dev.intentic.device.Graph
import dev.intentic.device.IntenticDevice
import dev.intentic.device.R
import dev.intentic.device.link.OkHttpSockets
import dev.intentic.device.protocol.EnrollResult
import dev.intentic.device.protocol.Enrollment
import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.store.Pairing
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

/**
 * Pairs this phone or watch with a sandbox. It opens from the pairing link or QR code (intentic.dev/phone/pair, or
 * intentic-device://pair, with the code in the fragment) or from a pasted code. Nothing is sent until the owner has read the
 * sandbox's address and tapped the button: a link anyone can send must not be able to pair the device by being opened.
 *
 * A watch card's link (intentic.dev/watch/pair, or intentic-device://watch) opened on a phone pairs nothing here: the phone
 * sends the code on to a watch connected to it ([DeviceHost.Wear]), and the watch asks its wearer on this same screen. An
 * app without Wear OS support (the editor's) says where to open it instead.
 */
class PairActivity : LookActivity() {
    private lateinit var ui: Ui
    private lateinit var content: LinearLayout
    private var pending: PhoneWire.Pairing? = null
    private var pendingCode: String? = null
    private var forWatch = false
    private var watches: List<DeviceHost.Watch>? = null
    private var message: String? = null
    private var enrolling = false

    override fun onCreate(savedInstanceState: Bundle?) {
        if (Graph.watch) {
            setTheme(R.style.Theme_IntenticDevice_Watch)
        }
        super.onCreate(savedInstanceState)
        ui = Ui(this, compact = Graph.watch)
        content = ui.column()
        if (Graph.watch) {
            title = "Pair this watch"
            setContentView(ui.watchScreen(this, content).also { it.requestFocus() })
        } else {
            content.setPadding(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(32))
            ui.screen(this, getString(R.string.device_connect_phone), content)
        }
        read(intent)
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        read(intent)
        render()
    }

    /** The code a link carried, if this was opened by one. Everything after the `#` is the code. */
    private fun read(from: Intent) {
        val link = from.dataString ?: return
        val parsed = PhoneWire.parsePairingCode(link)
        pending = parsed
        pendingCode = parsed?.let { PhoneWire.bareCode(link) }
        // On a watch every code pairs the watch itself, whichever link it came by.
        forWatch = parsed != null && !Graph.watch && PhoneWire.isWatchLink(link)
        message = when {
            parsed != null -> null
            Graph.watch -> "That link is not a pairing code this app can read. Copy a fresh one from your sandbox's watch card."
            else -> getString(R.string.device_pair_unreadable)
        }
        if (!forWatch) return
        watches = null
        Graph.host.wear?.watches(this) { found, why ->
            watches = found
            message = why ?: message
            render()
        }
    }

    private fun render() {
        content.removeAllViews()
        val found = pending
        when {
            Graph.watch -> onWatch(found)
            found != null && forWatch -> handOff(found)
            found != null -> ask(found)
            else -> askForCode()
        }
    }

    // --- on a phone --------------------------------------------------------------------------------------------------

    private fun askForCode() {
        content.addView(ui.title(getString(R.string.device_pair_code)))
        content.addView(ui.body(getString(R.string.device_pair_code_body), muted = true))
        val paste = pasteField(getString(R.string.device_pair_paste))
        content.addView(paste, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(12) })
        message?.let { content.addView(problem(it)) }
        content.addView(presses(ui.button(getString(R.string.device_pair_continue), Look.Tier.ACCENT) { take(paste, getString(R.string.device_pair_unreadable)) }))
    }

    private fun ask(found: PhoneWire.Pairing) {
        content.addView(ui.title(getString(R.string.device_pair_ask)))
        // The address itself, whatever name this app knows it by: it is what the person has to recognise.
        content.addView(ui.group(listOf(ui.row(found.url.removePrefix("https://"), note = Graph.host.sandboxName(found.url)))))
        val leaves = Graph.pairings.get()?.takeIf { it.sandboxUrl != found.url }
        val kept = Graph.rules?.keepsPairing(found.url)
        val refused = kept ?: if (found.url.startsWith("https://")) null else getString(R.string.device_pair_not_private)
        if (refused != null) {
            content.addView(problem(refused))
            content.addView(presses(ui.button(getString(R.string.device_cancel)) { finish() }))
            return
        }
        content.addView(ui.note(getString(R.string.device_pair_yours)))
        leaves?.let { content.addView(ui.note(getString(R.string.device_pair_replaces, Graph.host.sandboxName(it.sandboxUrl) ?: Graph.hostOf(it.sandboxUrl)))) }
        message?.let { content.addView(problem(it)) }
        val yes = ui.button(getString(if (enrolling) R.string.device_pair_doing else R.string.device_pair_yes), Look.Tier.ACCENT) { enroll(found) }
        yes.isEnabled = !enrolling
        yes.alpha = if (enrolling) 0.5f else 1f
        content.addView(presses(yes, ui.button(getString(R.string.device_cancel), Look.Tier.QUIET) { finish() }))
    }

    /** A watch card's code, opened on this phone: offer to send it to each connected watch, and pair nothing here. */
    private fun handOff(found: PhoneWire.Pairing) {
        content.addView(ui.title(getString(R.string.device_watch_title)))
        if (Graph.host.wear == null) {
            // This app cannot reach a watch (no Wear OS libraries in it).
            content.addView(ui.body(getString(R.string.device_watch_elsewhere)))
            content.addView(presses(ui.button(getString(R.string.device_cancel)) { finish() }))
            return
        }
        content.addView(ui.body(getString(R.string.device_watch_body, Graph.hostOf(found.url)), muted = true))
        message?.let { content.addView(ui.body(it)) }
        val listed = watches
        when {
            listed == null -> content.addView(ui.body(getString(R.string.device_watch_looking), muted = true))
            listed.isEmpty() -> content.addView(ui.body(getString(R.string.device_watch_none)))
            else -> content.addView(ui.group(listed.map { watch -> ui.row(getString(R.string.device_watch_send, watch.name), ink = Look.Ink.ACCENT, goes = false) { send(watch) } }), gap(12))
        }
        content.addView(ui.note(getString(R.string.device_watch_install)))
        content.addView(presses(ui.button(getString(R.string.device_cancel)) { finish() }))
    }

    private fun send(watch: DeviceHost.Watch) {
        val code = pendingCode ?: return
        val wear = Graph.host.wear ?: return
        message = getString(R.string.device_watch_sending, watch.name)
        render()
        wear.send(this, watch, code) { failure ->
            message = failure ?: getString(R.string.device_watch_sent, watch.name)
            render()
        }
    }

    private fun problem(text: String): View = ui.words(text, Look.Type.BODY, Look.Ink.WARNING).apply { setPadding(ui.dp(4), ui.dp(10), ui.dp(4), 0) }

    private fun presses(vararg buttons: TextView): View = ui.buttons(*buttons).apply { layoutParams = gap(14) }

    private fun gap(top: Int) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(top) }

    // --- on a watch, in its own short words ----------------------------------------------------------------------------

    private fun onWatch(found: PhoneWire.Pairing?) {
        val existing = Graph.pairings.get()
        content.addView(ui.title("Pair this watch"))
        if (found == null) {
            content.addView(ui.body("Scan the QR code on your watch's card in the sandbox with your phone: Intentic Device on the phone sends it here. Or paste the code."))
            message?.let { content.addView(ui.body(it)) }
            val paste = pasteField("Paste the pairing code or link")
            content.addView(paste)
            content.addView(ui.button("Continue") { take(paste, "That is not a pairing code. It starts with ixp1_ and comes from your sandbox's watch card.") })
            if (existing != null) {
                content.addView(ui.body("Already paired with ${Graph.hostOf(existing.sandboxUrl)}. A new pairing replaces it, after you confirm.", muted = true))
            }
            return
        }
        // Once a code has arrived the question is all a watch's screen has room for.
        message?.let { content.addView(ui.body(it)) }
        content.addView(ui.heading("Pair with this sandbox?"))
        content.addView(ui.body(breaking(found.url)))
        val kept = Graph.rules?.keepsPairing(found.url)
        if (kept != null) {
            content.addView(ui.body(kept))
        } else if (!found.url.startsWith("https://")) {
            content.addView(ui.body("This address does not use https, so what it sends would not be private. This app only pairs with https sandboxes."))
        } else {
            content.addView(ui.body("Only continue if this is your own sandbox. Once paired, your agent there can use this watch only as far as you allow, and you can pause or unpair at any time.", muted = true))
            if (existing != null) {
                content.addView(ui.body("This replaces your current pairing with ${Graph.hostOf(existing.sandboxUrl)}."))
            }
            val pair = ui.button(if (enrolling) "Pairing..." else "Pair with ${breaking(Graph.hostOf(found.url))}") { enroll(found) }
            pair.isEnabled = !enrolling
            content.addView(pair)
        }
        content.addView(ui.button("Cancel") {
            pending = null
            message = null
            render()
        })
    }

    /** An address has no spaces to wrap at; on a round watch it may break after its dots instead of running off the edge. */
    private fun breaking(address: String): String = address.replace(".", ".\u200B")

    // --- both --------------------------------------------------------------------------------------------------------

    private fun pasteField(hint: String): EditText =
        ui.field(hint).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            minLines = if (Graph.watch) 3 else 2
            tag = "paste"
        }

    private fun take(paste: EditText, unreadable: String) {
        val typed = paste.text.toString()
        val parsed = PhoneWire.parsePairingCode(typed)
        pending = parsed
        message = if (parsed == null) unreadable else null
        render()
        // What could not be read stays to be corrected.
        if (parsed == null) content.findViewWithTag<EditText>("paste")?.setText(typed)
    }

    private fun enroll(found: PhoneWire.Pairing) {
        if (enrolling || !found.url.startsWith("https://") || Graph.rules?.keepsPairing(found.url) != null) {
            return
        }
        enrolling = true
        message = null
        render()
        Thread({
            val result = try {
                OkHttpSockets.client().newCall(
                    Request.Builder().url(PhoneWire.enrollUrl(found.url)).header(PhoneWire.PAIR_HEADER, found.token).post("".toRequestBody()).build(),
                ).execute().use { Enrollment.interpret(it.code, it.body.string()) }
            } catch (error: IOException) {
                val host = Graph.hostOf(found.url)
                EnrollResult.Refused(if (Graph.watch) "Could not reach $host: ${error.message ?: "no answer"}." else getString(R.string.device_pair_unreached, host))
            }
            runOnUiThread {
                enrolling = false
                // Left before the sandbox answered: they did not go through with it.
                if (isFinishing) return@runOnUiThread
                when (result) {
                    is EnrollResult.Enrolled -> {
                        Graph.pair(Pairing(found.url, result.id, result.token))
                        IntenticDevice.opened(this)
                        startActivity(Intent(this, Graph.home()).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
                        finish()
                    }
                    is EnrollResult.Refused -> {
                        message = if (result.stale && !Graph.watch) getString(R.string.device_pair_stale) else result.message
                        render()
                    }
                }
            }
        }, "intentic-enroll").start()
    }
}
