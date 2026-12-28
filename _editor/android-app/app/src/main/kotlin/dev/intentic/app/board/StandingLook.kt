package dev.intentic.app.board

import androidx.annotation.StringRes
import dev.intentic.app.ui.Tag

/**
 * How a card says what holds it, one per [dev.intentic.app.core.Standing] (Standings.kt, generated from the web's table):
 * the corner's [word] and its [tag], and the [press] that answers it. A null word is said by the failure's kind or by the
 * sandbox's vocabulary.
 */
internal data class StandingLook(@StringRes val word: Int?, val tag: Tag, val press: Press?)

/** The one press a waiting card carries; [says] where its verb names the reason, which the corner then leaves out. */
internal data class Press(@StringRes val verb: Int, val says: Boolean)

/** A failure in the corner's [word], and the [line] a provider's words are led by; an advisory's own words are its line. */
internal data class FailureLook(@StringRes val word: Int, @StringRes val line: Int?)
