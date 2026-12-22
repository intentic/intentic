package dev.intentic.app.shell

import android.app.Activity
import android.app.AlertDialog
import dev.intentic.app.R
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.device.IntenticDevice

/**
 * Signing out, from every place that offers it. A phone somebody else manages stays signed in: its user and their agent
 * talk in this app, and an agent that cannot be heard cannot help either. How the phone is let go is said instead.
 */
object SignOut {
    fun ask(activity: Activity) {
        if (!kept(activity)) Calls.send(Request.SignOut)
    }

    /** Whether this phone stays signed in, having said why. */
    fun kept(activity: Activity): Boolean {
        val manager = IntenticDevice.managedBy() ?: return false
        AlertDialog.Builder(activity)
            .setTitle(R.string.phone_rules_signed_in_title)
            .setMessage(activity.getString(R.string.phone_rules_signed_in_note, manager))
            .setPositiveButton(android.R.string.ok, null)
            .show()
        return true
    }
}
