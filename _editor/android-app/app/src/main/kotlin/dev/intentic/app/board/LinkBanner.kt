package dev.intentic.app.board

import android.annotation.SuppressLint
import android.app.Activity
import android.view.View
import android.widget.TextView
import android.widget.Toast
import dev.intentic.app.R
import dev.intentic.app.auth.Passkeys
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui

/**
 * The slim line ([bannerOf]) a shell shows while the link to the open sandbox is not simply live: under the board's bar,
 * and over the composer in the assistant-only shell. A press signs in again or runs the passkey the sandbox asks for;
 * on any other one it only says how things stand.
 */
@SuppressLint("ViewConstructor", "AppCompatCustomView")
class LinkBanner(private val activity: Activity, private val ui: Ui) : TextView(activity) {
    private val ages = AgeText(activity)
    private var sandbox: String? = null

    // The core reconnects by itself once the ceremony went through; a closed sheet leaves the banner as it was.
    private var ceremony = false

    init {
        ui.style(this, Ui.Type.ITEM)
        setPadding(ui.dp(20), ui.dp(8), ui.dp(20), ui.dp(8))
        visibility = View.GONE
    }

    fun render(snapshot: Snapshot) {
        sandbox = snapshot.open
        val shown = bannerOf(snapshot.link, snapshot.openSandbox?.name, activity, ages)
        visibility = if (shown == null) View.GONE else View.VISIBLE
        if (shown == null) return
        text = shown.text
        setTextColor(ui.color(if (shown.trouble) R.color.warning else R.color.muted))
        setBackgroundColor(ui.color(if (shown.trouble) R.color.warning_tint else R.color.overlay))
        // A banner that is a button is a whole finger's height; one that only says something is no button at all
        // (setOnClickListener makes a view clickable even when handed null).
        val action: (() -> Unit)? = when {
            shown.signInAgain -> { -> Calls.send(Request.SignOut) }
            shown.passkey != null -> { -> passkey(shown.passkey) }
            else -> null
        }
        setOnClickListener(action?.let { run -> OnClickListener { run() } })
        isClickable = action != null
        minHeight = if (action != null) ui.dp(48) else 0
    }

    private fun passkey(asked: Passkey) {
        val sandbox = sandbox ?: return
        if (ceremony) {
            return
        }
        ceremony = true
        Passkeys(activity).run(sandbox, asked.register) { failed ->
            ceremony = false
            if (failed != null) {
                val sentence = activity.getString(if (asked.register) R.string.sandbox_sign_in_wall_passkey_not_added else R.string.sandbox_sign_in_wall_passkey_sign_in_incomplete)
                Toast.makeText(activity, "$sentence $failed".trim(), Toast.LENGTH_LONG).show()
            }
        }
    }
}
