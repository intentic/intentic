package dev.intentic.app.conversation

import android.content.Context
import android.icu.text.CompactDecimalFormat
import dev.intentic.app.R
import dev.intentic.app.core.NextMessage
import dev.intentic.app.core.NextStart
import dev.intentic.app.core.NextWay

/**
 * What the conversation's next message starts from, on the composer's row beside the Send it is about (the web's
 * `ComposerNextPill.vue`): as the sandbox [says] it, and another way [asked] for, which the next message takes with it.
 */
class NextStarts {
    var says: NextMessage? = null
    var asked: NextWay? = null

    /**
     * The way the next message goes, where it is worth saying; null where nothing is. One that reads its whole context
     * again says so before a word is typed, a warm one only over words ([typed]). A way asked for stays whatever changes
     * round it. [settled]: something else already decides what Send does.
     */
    fun way(typed: Boolean, settled: Boolean): NextWay? {
        val said = says
        return asked ?: if (settled || said == null || !(said.cold || typed)) null else said.suggested
    }

    /** The sandbox's own way asks for nothing, and only that one can be the trimmed copy. */
    fun pick(way: NextWay) {
        asked = way.takeUnless { it == says?.suggested || it == NextWay.Trim }
    }

    companion object {
        fun label(way: NextWay): Int = when (way) {
            NextWay.Carry -> R.string.chat_handoff_choice_carry
            NextWay.Trim -> R.string.chat_handoff_choice_trim
            NextWay.Fresh -> R.string.chat_handoff_choice_summary
        }

        fun icon(way: NextWay): Int = when (way) {
            NextWay.Carry -> R.drawable.glyph_history
            NextWay.Trim -> R.drawable.glyph_eraser
            NextWay.Fresh -> R.drawable.glyph_align_left
        }

        fun note(context: Context, start: NextStart): String = when (start.way) {
            NextWay.Carry -> context.getString(R.string.chat_next_message_carry_note)
            NextWay.Trim -> context.getString(R.string.chat_next_message_trim_note, (start.cleared ?: 0u).toInt())
            NextWay.Fresh -> context.getString(if (start.summarized) R.string.chat_next_message_summary_note else R.string.chat_next_message_recent_note)
        }

        /** "96K", "1.2M", in the language the app speaks. */
        fun size(context: Context, tokens: Double): String =
            CompactDecimalFormat.getInstance(context.resources.configuration.locales[0], CompactDecimalFormat.CompactStyle.SHORT)
                .apply { maximumFractionDigits = 1 }
                .format(tokens)
    }
}
