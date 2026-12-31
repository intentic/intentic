package dev.intentic.app.conversation

import android.content.Context
import dev.intentic.app.R
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.ui.offline

/** Why what waits in a chat stays as it is: changed from somewhere else since it was read, or waiting no more. */
internal fun Context.whyStays(failed: OutcomeFailedInner): String =
    when (failed.code) {
        "PRECONDITION_FAILED" -> getString(R.string.chat_turn_client_queue_changed_elsewhere)
        "NOT_FOUND" -> getString(R.string.chat_turn_client_queue_gone)
        else -> whyUnanswered(failed)
    }

/**
 * Why an answer did not go, by the core's code for it: nobody was reached, or a secret in it could not be stored, and so
 * nothing was sent. Anything else in the core's own words.
 */
internal fun Context.whyUnanswered(failed: OutcomeFailedInner): String =
    when (failed.code) {
        "NO_CONNECTION" -> getString(if (offline()) R.string.sandbox_diagnosis_offline_title else R.string.sandbox_diagnosis_platform_down_title)
        "SECRET_NOT_KEPT" -> "${getString(R.string.chat_answer_could_not_keep)}: ${failed.message}"
        else -> failed.message
    }
