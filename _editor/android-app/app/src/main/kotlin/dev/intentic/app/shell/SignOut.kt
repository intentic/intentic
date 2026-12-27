package dev.intentic.app.shell

import android.app.Activity
import android.app.AlertDialog
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.core.SessionState
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.showOverSandbox
import dev.intentic.device.IntenticDevice

/**
 * Signing out, from every place that offers it. A phone somebody else manages stays signed in: its user and their agent
 * talk in this app, and an agent that cannot be heard cannot help either. How the phone is let go is said instead.
 */
object SignOut {
    // Asked for here or on the page: the end of the session is no news to the person then.
    private var asked = false

    /** Whose session ended without their asking (the platform's word, or a sandbox that wants a fresh sign-in), until somebody signs in. */
    var lapsed: String? = null
        private set

    fun send() {
        asked = true
        Calls.send(Request.SignOut)
    }

    /** The session as it goes from [before] to [now], heard ahead of any screen (IntenticApp). */
    fun heard(before: SessionState?, now: SessionState?) {
        if (before is SessionState.SignedIn && now is SessionState.SignedOut) lapsed = before.content.email.takeUnless { asked }
        if (now is SessionState.SignedIn) lapsed = null
        if (before is SessionState.SignedIn != now is SessionState.SignedIn) asked = false
    }

    /** Asks first, whose account named: one stray press at the foot of a list ended the session, and signing in again takes a code or a browser. */
    fun ask(activity: Activity) {
        if (kept(activity)) return
        val email = (AppState.snapshot.session as? SessionState.SignedIn)?.content?.email ?: return send()
        AlertDialog.Builder(activity)
            .setTitle(R.string.shell_words_sign_out)
            .setMessage(email)
            .setNegativeButton(R.string.ui_action_cancel, null)
            .setPositiveButton(R.string.shell_words_sign_out) { _, _ -> send() }
            .create().showOverSandbox(activity)
    }

    /** Whether this phone stays signed in, having said why. */
    fun kept(activity: Activity): Boolean {
        val manager = IntenticDevice.managedBy() ?: return false
        AlertDialog.Builder(activity)
            .setTitle(R.string.phone_rules_signed_in_title)
            .setMessage(activity.getString(R.string.phone_rules_signed_in_note, manager))
            .setPositiveButton(android.R.string.ok, null)
            .create().showOverSandbox(activity)
        return true
    }
}
