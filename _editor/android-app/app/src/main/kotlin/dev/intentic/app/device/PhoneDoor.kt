package dev.intentic.app.device

import android.content.Context
import android.net.Uri
import dev.intentic.device.IntenticDevice

/**
 * "Agent on this phone", wherever it is pressed. A phone no sandbox holds yet goes to the web's own page for connecting it
 * (`/phones/connect`): one press there makes its card and follows a pairing link, which comes back to this app
 * (web/WebClient.kt). A paired one opens the phone's own screen, with what is still to switch on.
 */
object PhoneDoor {
    /** The page that connects this phone to the open sandbox, or null when there is nothing to connect. */
    fun page(): String? = if (IntenticDevice.status() == IntenticDevice.Status.UNPAIRED) connecting() else null

    /** The page that connects this phone to whichever sandbox it is opened on. */
    fun connecting(): String = "/phones/connect?name=${Uri.encode(IntenticDevice.phoneName())}"

    fun settings(context: Context) = context.startActivity(IntenticDevice.settings(context))
}
