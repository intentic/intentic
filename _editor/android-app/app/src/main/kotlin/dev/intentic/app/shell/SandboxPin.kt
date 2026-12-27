package dev.intentic.app.shell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View.MeasureSpec
import android.widget.Toast
import androidx.core.view.drawToBitmap
import dev.intentic.app.R
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.askShortcutName
import java.util.UUID
import kotlin.concurrent.thread

/** A launcher pin belongs to its sandbox even when another one was open last. It never joins the recent chats. */
internal object SandboxPin {
    private const val ACTION = "dev.intentic.app.action.OPEN_SANDBOX"
    private const val SANDBOX = "dev.intentic.app.pin.sandbox"

    fun supported(context: Context): Boolean =
        context.getSystemService(ShortcutManager::class.java)?.isRequestPinShortcutSupported == true

    fun ask(activity: Activity, sandbox: SandboxRow) {
        val app = activity.applicationContext
        val bitmap = icon(activity, sandbox)
        askShortcutName(activity, sandbox.name, bitmap) { label ->
            // The launcher can take seconds to answer. A true result means it took the request, not that the
            // user accepted its confirmation. Cancelling there needs no message here.
            thread(name = "sandbox-pin") {
                val requested = try {
                    app.getSystemService(ShortcutManager::class.java)?.requestPinShortcut(shortcut(app, sandbox.id, label, bitmap), null) == true
                } catch (error: RuntimeException) {
                    Log.w("SandboxPin", "Launcher refused the shortcut", error)
                    false
                }
                if (!requested) Handler(Looper.getMainLooper()).post {
                    Toast.makeText(app, R.string.shell_mobile_menu_pin_failed, Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    // The same tile as the switcher, without the transient count, selection or presence dot.
    private fun icon(activity: Activity, sandbox: SandboxRow): Bitmap {
        val tile = sandboxLogo(Ui(activity), sandbox.name, sandbox.logo, size = 56)
        val side = tile.layoutParams.width
        val exact = MeasureSpec.makeMeasureSpec(side, MeasureSpec.EXACTLY)
        tile.measure(exact, exact)
        tile.layout(0, 0, side, side)
        return tile.drawToBitmap()
    }

    // Android reuses an existing shortcut's label for the same ID. A new alias must leave the old icon alone.
    internal fun shortcut(context: Context, id: String, label: String, bitmap: Bitmap): ShortcutInfo =
        ShortcutInfo.Builder(context, "sandbox:$id/${UUID.nameUUIDFromBytes(label.toByteArray())}")
            .setShortLabel(label)
            .setIcon(Icon.createWithBitmap(bitmap))
            .setIntent(Intent(context, MainActivity::class.java).setAction(ACTION).putExtra(SANDBOX, id))
            .build()

    fun target(intent: Intent?): String? =
        intent?.takeIf { it.action == ACTION }?.getStringExtra(SANDBOX)?.takeIf { it.isNotBlank() }
}

/** Opening the sandbox emits its cached board before the new selection. Switch only once and wait for both. */
internal class PinLaunch(val id: String) {
    enum class Step { WAIT, SWITCH, SHOW, UNAVAILABLE }

    private var requested = false

    fun step(snapshot: Snapshot): Step {
        if (!snapshot.settled) return Step.WAIT
        // Launcher intents can also come from other apps. Only accept a full ID on this account, never a URL suffix.
        if (snapshot.sandboxes.none { it.id == id && !it.unfinished }) return Step.UNAVAILABLE
        if (snapshot.open == id) return Step.SHOW
        if (requested) return Step.WAIT
        requested = true
        return Step.SWITCH
    }
}
