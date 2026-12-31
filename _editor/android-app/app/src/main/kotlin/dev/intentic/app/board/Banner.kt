package dev.intentic.app.board

import android.content.Context
import dev.intentic.app.R
import dev.intentic.app.core.LinkState

/**
 * What a shell says of the link to the open sandbox when it is not simply live. [wait]: nothing to do but wait, which the
 * board says in its bar instead ([LinkLine]). [silent]: it has not answered for a while, and its page says why and what to do.
 */
data class Banner(val text: String, val trouble: Boolean, val signInAgain: Boolean = false, val passkey: Passkey? = null, val wait: Boolean = false, val silent: Boolean = false)

/** A sandbox that opens only with a passkey: sign in with this person's, or add one when they have none yet. */
data class Passkey(val register: Boolean)

fun bannerOf(link: LinkState?, sandbox: String?, context: Context, ages: AgeText): Banner? =
    when (link) {
        null, LinkState.Live -> null
        LinkState.Connecting -> Banner(context.getString(R.string.sandbox_wait_opening, sandbox.orEmpty()), trouble = false, wait = true)
        is LinkState.Reconnecting -> if (offline(context)) {
            Banner(LinkWord.OFFLINE.say(context, sandbox.orEmpty()), trouble = true, wait = true)
        } else {
            val wait = ages.seconds(((link.content.retryInMs.toLong() + 999) / 1000).toInt())
            Banner("${context.getString(R.string.desktop_desktop_reconnecting)} ${context.getString(R.string.chat_chat_turn_status_retrying_in, wait)}", trouble = true, wait = true)
        }
        // Asleep, and asked to wake: on its way back, so news rather than trouble, as Connecting is.
        LinkState.Waking -> Banner(context.getString(R.string.sandbox_diagnosis_asleep_title, sandbox.orEmpty()), trouble = false, wait = true)
        // The core's own sentence: why the sandbox would not open for this account.
        is LinkState.Refused -> Banner(link.content.reason, trouble = true)
        LinkState.SignInRequired -> Banner(context.getString(R.string.shell_notification_sources_sign_in_again), trouble = true, signInAgain = true)
        is LinkState.PasskeyRequired -> {
            val enrolled = link.content.enrolled
            val words = if (enrolled) R.string.sandbox_sign_in_wall_use_passkey else R.string.sandbox_sign_in_wall_add_passkey_to_continue
            Banner(context.getString(words), trouble = true, passkey = Passkey(register = !enrolled))
        }
    }
