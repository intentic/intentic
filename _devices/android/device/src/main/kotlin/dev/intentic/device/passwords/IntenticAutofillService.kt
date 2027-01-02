package dev.intentic.device.passwords

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveInfo
import android.service.autofill.SaveRequest
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import android.widget.Toast
import dev.intentic.device.Graph
import dev.intentic.device.R
import org.json.JSONObject

/** Android's autofill hook: offer to fill from the owner's Passwords on a paired computer, and to save new sign-ins. */
class IntenticAutofillService : AutofillService() {
    override fun onFillRequest(request: FillRequest, cancellationSignal: android.os.CancellationSignal, callback: FillCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure ?: return callback.onSuccess(null)
        val parsed = parseStructure(structure)
        if (parsed.skip || parsed.passwordId == null) {
            return callback.onSuccess(null)
        }
        val pairing = Graph.pairings.get() ?: return callback.onSuccess(null)
        val keyring = Graph.passwords.settings.saveToKeyring ?: Graph.passwords.defaultSaveTarget()
        if (keyring == null || !Graph.passwords.settings.isPaired(keyring)) {
            return callback.onSuccess(null)
        }
        val authIntent = PasswordsAuthActivity.intent(this, keyring, parsed.origin, parsed.usernameId, parsed.passwordId)
        val pending = PendingIntent.getActivity(
            this,
            parsed.passwordId.hashCode(),
            authIntent,
            PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val presentation = RemoteViews(packageName, R.layout.device_autofill_chip).apply {
            setTextViewText(R.id.device_autofill_label, "Fill with Intentic")
        }
        val dataset = Dataset.Builder(presentation)
            .setAuthentication(pending.intentSender)
            .build()
        val saveIds = buildList {
            parsed.usernameId?.let { add(it) }
            parsed.passwordId?.let { add(it) }
        }.toTypedArray()
        val saveInfo = if (saveIds.isNotEmpty()) {
            SaveInfo.Builder(SaveInfo.SAVE_DATA_TYPE_USERNAME or SaveInfo.SAVE_DATA_TYPE_PASSWORD, saveIds).build()
        } else {
            null
        }
        val responseBuilder = FillResponse.Builder().addDataset(dataset)
        if (saveInfo != null) {
            responseBuilder.setSaveInfo(saveInfo)
        }
        callback.onSuccess(responseBuilder.build())
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        val pairing = Graph.pairings.get()
        if (pairing == null) {
            callback.onFailure("Pair this phone first.")
            return
        }
        val keyringDevice = Graph.passwords.settings.saveToKeyring ?: Graph.passwords.defaultSaveTarget()
        val inbox = Graph.passwords.inboxKey(keyringDevice)
        if (keyringDevice == null || inbox == null) {
            Toast.makeText(this, "No computer is ready to save passwords.", Toast.LENGTH_LONG).show()
            callback.onFailure("No computer ready.")
            return
        }
        val structure = request.fillContexts.lastOrNull()?.structure ?: return callback.onFailure("Nothing to save.")
        val parsed = parseStructure(structure, readValues = true)
        val client = request.clientState
        var password = client?.getCharSequence("password")?.toString()
        var username = client?.getCharSequence("username")?.toString()
        if (password.isNullOrEmpty()) {
            password = parsed.passwordValue
        }
        if (username.isNullOrEmpty()) {
            username = parsed.usernameValue
        }
        if (password.isNullOrEmpty()) {
            return callback.onFailure("No password to save.")
        }
        val finalPassword = password
        val finalUsername = username
        Thread({
            val keys = Graph.passwords.phoneKeys.load(this, pairing.id, android.os.Build.MODEL)
            val at = System.currentTimeMillis()
            val via = keys.label
            val sealed = Seal.sealRandom(inbox.key, inbox.pq, finalPassword, Seal.captureAad(via, at))
            val item = JSONObject()
                .put("origin", parsed.origin)
                .apply { if (!finalUsername.isNullOrBlank()) put("username", finalUsername) }
                .put("sealed", sealed.toJson())
                .put("source", "phone")
                .put("via", via)
                .put("kind", "password")
                .put("at", at)
            when (val result = Graph.passwords.client.capture(pairing, keyringDevice, item)) {
                is PasswordsClient.Result.Ok -> callback.onSuccess()
                is PasswordsClient.Result.Refused -> callback.onFailure(result.message)
            }
        }, "intentic-save").start()
    }

    private data class StructureParsed(
        val origin: JSONObject,
        val usernameId: AutofillId?,
        val passwordId: AutofillId?,
        val skip: Boolean,
        val usernameValue: String? = null,
        val passwordValue: String? = null,
    )

    private fun parseStructure(structure: AssistStructure, readValues: Boolean = false): StructureParsed {
        val fields = mutableListOf<Pair<String, AutofillFields.Hint>>()
        val ids = HashMap<String, AutofillId>()
        val values = if (readValues) HashMap<AutofillId, String>() else null
        val packageName = structure.activityComponent.packageName
        for (windowIndex in 0 until structure.windowNodeCount) {
            collect(structure.getWindowNodeAt(windowIndex).rootViewNode, fields, ids, values, packageName)
        }
        val parsed = AutofillFields.parse(fields)
        val usernameId = parsed.usernameId?.let { ids[it] }
        val passwordId = parsed.passwordId?.let { ids[it] }
        return StructureParsed(
            origin = parsed.origin,
            usernameId = usernameId,
            passwordId = passwordId,
            skip = parsed.skip,
            usernameValue = usernameId?.let { values?.get(it) },
            passwordValue = passwordId?.let { values?.get(it) },
        )
    }

    private fun collect(
        node: AssistStructure.ViewNode,
        out: MutableList<Pair<String, AutofillFields.Hint>>,
        ids: HashMap<String, AutofillId>,
        values: HashMap<AutofillId, String>?,
        packageName: String,
    ) {
        val autofillId = node.autofillId
        val id = node.idEntry ?: autofillId?.toString()
        if (id != null) {
            if (autofillId != null) {
                ids[id] = autofillId
                if (values != null) {
                    node.autofillValue?.textValue?.toString()?.let { values[autofillId] = it }
                }
            }
            val hints = node.autofillHints?.toList() ?: emptyList()
            out += id to AutofillFields.Hint(
                autofillHints = hints,
                inputType = node.inputType,
                idEntry = node.idEntry,
                hint = node.hint,
                webDomain = node.webDomain,
                packageName = packageName,
            )
            for (index in 0 until node.childCount) {
                collect(node.getChildAt(index), out, ids, values, packageName)
            }
        }
    }
}
