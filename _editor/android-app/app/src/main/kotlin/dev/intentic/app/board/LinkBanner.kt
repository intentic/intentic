package dev.intentic.app.board

import android.annotation.SuppressLint
import android.app.Activity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Toast
import dev.intentic.app.R
import dev.intentic.app.auth.Passkeys
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui

/**
 * The strip ([bannerOf]) a shell shows while the link to the open sandbox is not simply live: under the board's bar, and
 * over the composer in the assistant-only shell. Where the sandbox asks for something the whole strip is the press, its
 * chevron saying so: it signs in again or runs the passkey. On any other it only says how things stand. The board's
 * ([asksOnly]) leaves out what is only a wait, which its bar says without moving the cards. A sandbox that has not
 * answered for as long as the web gives a reconnect ([QUIET]) is no wait any more: [mends] opens its page, where the web
 * says what is wrong and offers what mends it; null in a shell whose reader can do nothing about it.
 */
@SuppressLint("ViewConstructor")
class LinkBanner(private val activity: Activity, private val ui: Ui, private val asksOnly: Boolean = false, private val mends: ((sandbox: String) -> Unit)? = null) : FrameLayout(activity) {
    private val ages = AgeText(activity)
    private var sandbox: String? = null
    private val line = LinkLine { offline(activity) }
    private var last: Snapshot? = null
    private val later = Runnable { last?.let(::render) }

    // The core reconnects by itself once the ceremony went through; a closed sheet leaves the banner as it was.
    private var ceremony = false
    private var shown: Banner? = null

    private val icon = piece().apply {
        layoutParams = LinearLayout.LayoutParams(ui.dp(18), ui.dp(18)).apply { marginEnd = ui.dp(10) }
    }
    private val words = ui.text("", Ui.Type.ITEM).apply {
        layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
    }
    private val chevron = piece().apply {
        layoutParams = LinearLayout.LayoutParams(ui.dp(14), ui.dp(14)).apply { marginStart = ui.dp(10) }
    }
    private val strip = ui.row(icon, words, chevron).apply { setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(8)) }

    init {
        setPadding(ui.dp(12), ui.dp(4), ui.dp(12), ui.dp(4))
        addView(strip, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        visibility = View.GONE
    }

    private fun piece() = ImageView(activity).apply { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    fun render(snapshot: Snapshot) {
        sandbox = snapshot.open
        last = snapshot
        val next = (silent(snapshot) ?: bannerOf(snapshot.link, snapshot.openSandbox?.name, activity, ages))?.takeUnless { asksOnly && it.wait }
        if (next == shown) return
        shown = next
        visibility = if (next == null) View.GONE else View.VISIBLE
        if (next == null) return
        val ink = if (next.trouble) R.color.warning else R.color.muted
        val mark = when {
            next.passkey != null -> R.drawable.glyph_key
            next.signInAgain -> R.drawable.glyph_user
            next.wait -> null
            else -> R.drawable.glyph_exclamation_triangle
        }
        icon.visibility = if (mark == null) View.GONE else View.VISIBLE
        mark?.let { icon.setImageDrawable(ui.icon(it, ink)) }
        words.text = next.text
        words.setTextColor(ui.color(if (next.wait) ink else R.color.content))
        // A strip that is a button is a whole finger's height; one that only says something is no button at all
        // (setOnClickListener makes a view clickable even when handed null).
        val action: (() -> Unit)? = when {
            next.signInAgain -> { -> Calls.send(Request.SignOut) }
            next.passkey != null -> { -> passkey(next.passkey) }
            next.silent -> { -> sandbox?.let { mends?.invoke(it) } }
            else -> null
        }
        chevron.visibility = if (action == null) View.GONE else View.VISIBLE
        if (action != null) chevron.setImageDrawable(ui.icon(R.drawable.glyph_chevron_right, ink))
        val face = ui.surface(if (next.trouble) R.color.warning_tint else R.color.overlay, radius = CORNER)
        strip.background = if (action == null) face else ui.press(face, CORNER.toFloat())
        strip.setOnClickListener(action?.let { run -> OnClickListener { run() } })
        strip.isClickable = action != null
        strip.isFocusable = action != null
        strip.minimumHeight = if (action != null) ui.dp(48) else 0
    }

    // That it does not answer, once it has not for [QUIET]; until then, asked again when it will have been that long.
    private fun silent(snapshot: Snapshot): Banner? {
        removeCallbacks(later)
        line.next(snapshot.open, snapshot.link)
        val left = QUIET - (line.silence ?: return null)
        if (mends == null) return null
        if (left > 0) {
            postDelayed(later, left)
            return null
        }
        return Banner(activity.getString(R.string.sandbox_diagnosis_stuck_title, snapshot.openSandbox?.name.orEmpty()), trouble = true, silent = true)
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility != View.VISIBLE) return
        line.seen()
        last?.let(::render)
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

    private companion object {
        const val CORNER = 14

        /** The web's `SANDBOX_QUIET_AFTER_MS`. */
        const val QUIET = 30_000L
    }
}
