package dev.intentic.device.rules

import android.app.Activity
import android.widget.LinearLayout
import dev.intentic.device.tools.NoticeRecord
import dev.intentic.device.ui.Ui
import org.json.JSONObject

/**
 * What a phone says of the rules it holds (`facts.rules`, PhoneRulesFactsSchema in
 * _shared/sandbox-contract/src/schemas/phone-rules.ts).
 */
data class RulesFacts(
    /** The newest policy the sandbox sent, answered or not; 0 when it never sent one. */
    val revision: Long,
    /** "none", "pending", "accepted" or "declined". */
    val management: String,
    /** "managed" (Android closes apps for this one), "basic" (it sends the person home) or "none". */
    val enforcement: String,
    /** The service that hears which app is in front is running. */
    val watching: Boolean,
)

/**
 * Phone rules, as this library sees them: the wire asks through it, the notification listener tells it what was posted,
 * and the pairing screens ask whether the pairing may go. The library holds no rule itself. Only an app whose
 * [dev.intentic.device.DeviceControl.rules] answers one does (a `direct` build, with the `:control` module), because holding
 * a rule takes an accessibility service, which the store builds must not carry; the code, services and receivers live there.
 */
interface PhoneRules {
    /**
     * Who manages this phone, as its user is told, or null while nobody does. Only an accepted management counts. Somebody
     * else answers for a managed phone: what its agent may do is theirs to say, and its user cannot stop it.
     */
    fun manager(): String?

    fun facts(): RulesFacts

    /**
     * One whole policy from the sandbox. Throws [dev.intentic.device.protocol.RpcError] for one this phone cannot read, and
     * then keeps the one it holds.
     */
    fun setRules(params: JSONObject)

    /** What happened since the last signal the sandbox kept: `{epoch, signals, more}`. */
    fun signals(ask: JSONObject): JSONObject

    /** Another app posted a notification. Compared here with the phrases the policy watches for, and dropped if none match. */
    fun noticed(record: NoticeRecord)

    /** Why the phone's user may not unpair, or pair with [sandboxUrl] instead, right now; null when they may. */
    fun keepsPairing(sandboxUrl: String? = null): String?

    /** A pairing with [sandboxUrl] was saved. Rules another sandbox sent, and what was logged for it, go. */
    fun paired(sandboxUrl: String)

    /** The pairing is gone, by the user's hand or revoked by the sandbox: whatever the rules hold is let go, all of it. */
    fun unpaired()

    /** The rules' part of the phone's main screen. */
    fun section(activity: Activity, ui: Ui, content: LinearLayout)

    /** Key for [dev.intentic.device.ui.Ui.Part]: null hides the section, equal keys skip rebuilding it. */
    fun sectionKey(): Any? = Any()
}
