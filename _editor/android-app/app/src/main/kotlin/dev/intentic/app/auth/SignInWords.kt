package dev.intentic.app.auth

import android.content.Context
import dev.intentic.app.R
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.ui.offline

/** What a person was doing when a sign-in call failed: what is said when the answer names no case of its own. */
enum class SignInStep(val failed: Int) {
    GOOGLE(R.string.auth_use_auth_google_refused),
    SEND_CODE(R.string.auth_email_code_send_failed),
    ENTER_CODE(R.string.auth_email_code_sign_in_failed),
    BROWSER(R.string.auth_desktop_auth_complete_expired),
}

/**
 * The sentence for a failed sign-in call, by the core's [code] for it: that nobody answered (and whether this phone is
 * [offline]), Better Auth's refusals in the web's own sentences (`client/auth/emailCode.ts`), and for anything else what
 * [step] did not do. Never the core's message, which is English and for the log.
 */
fun signInFailure(code: String?, step: SignInStep, offline: Boolean): Int =
    when (code) {
        "NO_CONNECTION" -> if (offline) R.string.sandbox_diagnosis_offline_title else R.string.sandbox_diagnosis_platform_down_title
        "INVALID_OTP" -> R.string.auth_email_code_invalid
        "OTP_EXPIRED" -> R.string.auth_email_code_expired
        "TOO_MANY_ATTEMPTS" -> R.string.auth_email_code_too_many_attempts
        "INVALID_EMAIL" -> R.string.sandbox_sandbox_access_enter_valid_email_address
        // The same refusal for asking for codes too fast and for entering them too fast.
        "TOO_MANY_REQUESTS", "RATE_LIMITED" -> if (step == SignInStep.ENTER_CODE) R.string.auth_email_code_too_many_tries else R.string.auth_email_code_rate_limited
        else -> step.failed
    }

internal fun Context.sentence(failed: OutcomeFailedInner, step: SignInStep): String = getString(signInFailure(failed.code, step, offline()))

/** Whether [typed] could be an address: something, an `@`, and something after it. The platform is the judge of the rest. */
internal fun looksLikeAddress(typed: String): Boolean = Regex("[^@\\s]+@[^@\\s]+").matches(typed)
