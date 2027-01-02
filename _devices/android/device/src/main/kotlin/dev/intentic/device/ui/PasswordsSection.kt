package dev.intentic.device.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.View
import android.view.autofill.AutofillManager
import android.widget.LinearLayout
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import dev.intentic.device.Graph
import dev.intentic.device.R
import dev.intentic.device.passwords.PasswordsClient
import dev.intentic.device.passwords.PasswordsClient.Keyring
import dev.intentic.device.store.Pairing
import org.json.JSONObject

/** Passwords on the main screen: whether this phone fills them, the computers they come from, and where new ones go. */
object PasswordsSection {
    /** What the section would say, or null for nothing: while the computers load, and where there is none to fill from. */
    fun key(activity: Activity, keyrings: PasswordsClient.Result<List<Keyring>>?, fills: Boolean? = fills(activity)): Any? {
        return when (keyrings) {
            null -> null
            is PasswordsClient.Result.Refused -> listOf(fills, null)
            is PasswordsClient.Result.Ok ->
                if (keyrings.value.isEmpty() && fills != true) null else listOf(fills, keyrings.value, Graph.passwords.settings.saveToKeyring)
        }
    }

    fun render(
        activity: Activity,
        ui: Ui,
        content: LinearLayout,
        pairing: Pairing,
        keyrings: PasswordsClient.Result<List<Keyring>>?,
        fills: Boolean? = fills(activity),
        again: () -> Unit,
    ) {
        val rows = ArrayList<View>()
        fills?.let { on ->
            val fill = activity.getString(R.string.device_fill)
            rows += if (on) ui.row(fill, value = activity.getString(R.string.device_on)) else ui.row(fill, value = activity.getString(R.string.device_off)) { askToFill(activity) }
        }
        when (keyrings) {
            is PasswordsClient.Result.Refused -> rows += ui.row(activity.getString(R.string.device_keys_failed), value = activity.getString(R.string.device_try_again), valueInk = Look.Ink.ACCENT, goes = false, press = again)
            is PasswordsClient.Result.Ok -> {
                Graph.passwords.rememberKeyrings(keyrings.value)
                keyrings.value.forEach { rows += computer(activity, ui, pairing, it, again) }
                val takes = keyrings.value.filter { it.inbox != null && it.remember && it.online && !it.locked }
                // One computer to save to is no choice.
                if (takes.size > 1) {
                    val now = takes.firstOrNull { it.device == Graph.passwords.settings.saveToKeyring } ?: takes.first()
                    rows += ui.row(activity.getString(R.string.device_save_to), value = now.label) { chooseSaveTo(activity, takes, now) }
                }
            }
            null -> Unit
        }
        content.addView(ui.heading(activity.getString(R.string.device_passwords)))
        content.addView(ui.group(rows))
    }

    /** Whether Android fills with this app; null where it cannot fill at all. */
    fun fills(activity: Activity): Boolean? =
        activity.getSystemService(AutofillManager::class.java)?.takeIf { it.isAutofillSupported }?.hasEnabledAutofillServices()

    private fun askToFill(activity: Activity) {
        try {
            activity.startActivity(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, Uri.parse("package:${activity.packageName}")))
        } catch (none: ActivityNotFoundException) {
            activity.startActivity(Intent(Settings.ACTION_SETTINGS))
        }
    }

    private fun computer(activity: Activity, ui: Ui, pairing: Pairing, row: Keyring, again: () -> Unit): View {
        val stands = activity.getString(
            when {
                !row.online -> R.string.device_keys_offline
                row.locked -> R.string.device_keys_locked
                row.paired -> R.string.device_keys_paired
                else -> R.string.device_keys_unpaired
            },
        )
        if (!row.online || row.inbox == null) return ui.row(row.label, value = stands)
        return ui.row(row.label, value = stands) {
            val code = Graph.passwords.settings.pairedFingerprint(row.device).takeIf { row.paired }
            AlertDialog.Builder(activity)
                .setTitle(if (row.paired) row.label else activity.getString(R.string.device_keys_ask, row.label))
                .setMessage(code?.let { activity.getString(R.string.device_keys_theirs, it) } ?: activity.getString(R.string.device_keys_ask_body))
                .setPositiveButton(if (row.paired) R.string.device_keys_again else R.string.device_keys_connect) { _, _ -> pair(activity, pairing, row, again) }
                .setNegativeButton(R.string.device_cancel, null)
                .show()
        }
    }

    private fun chooseSaveTo(activity: Activity, takes: List<Keyring>, now: Keyring) {
        AlertDialog.Builder(activity)
            .setTitle(R.string.device_save_to)
            .setSingleChoiceItems(takes.map { it.label }.toTypedArray(), takes.indexOf(now)) { dialog, choice ->
                Graph.passwords.settings.saveToKeyring = takes[choice].device
                Graph.changes.fire()
                dialog.dismiss()
            }
            .setNegativeButton(R.string.device_cancel, null)
            .show()
    }

    private fun pair(activity: Activity, pairing: Pairing, row: Keyring, again: () -> Unit) {
        Thread({
            val keys = Graph.passwords.phoneKeys.load(activity, pairing.id, Build.MODEL)
            // The phone's post-quantum key only to a keyring that listed its own: an older one refuses the field.
            val withPq = row.inboxPq != null && keys.sealPq != null
            val phone = JSONObject()
                .put("device", keys.deviceId)
                .put("label", keys.label)
                .put("seal", keys.seal.publicKey)
                .put("presence", keys.presenceSpkiBase64)
                .apply { if (withPq) put("sealPq", keys.sealPq) }
            when (val result = Graph.passwords.client.pair(pairing, row.device, phone)) {
                is PasswordsClient.Result.Ok -> {
                    Graph.passwords.settings.setPaired(row.device, true)
                    Graph.passwords.settings.setPairedFingerprint(row.device, result.value.keyringFingerprint)
                    if (Graph.passwords.settings.saveToKeyring == null && row.remember) {
                        Graph.passwords.settings.saveToKeyring = row.device
                    }
                    activity.runOnUiThread {
                        again()
                        // Compared by eye with what the computer shows, so it stays until it has been.
                        if (!activity.isFinishing) {
                            AlertDialog.Builder(activity)
                                .setTitle(activity.getString(R.string.device_keys_check, row.label))
                                .setMessage(activity.getString(R.string.device_keys_check_body, keys.pairingFingerprint(withPq)))
                                .setPositiveButton(R.string.device_ok, null)
                                .show()
                        }
                    }
                }
                is PasswordsClient.Result.Refused -> activity.runOnUiThread {
                    Toast.makeText(activity, result.message, Toast.LENGTH_LONG).show()
                }
            }
        }, "intentic-pair-passwords").start()
    }
}
