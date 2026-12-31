package dev.intentic.app.board

import android.content.Context
import android.icu.text.MeasureFormat
import android.icu.text.RelativeDateTimeFormatter
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.icu.util.ULocale
import android.icu.text.DisplayContext
import android.text.format.DateUtils
import dev.intentic.app.R
import dev.intentic.app.core.Booked

/**
 * An [Age] in words, a wait in seconds and when something booked goes, in the phone's language. The wording is CLDR's, through ICU, as the web's
 * is through Intl: units no translator writes ("2m", "2 Min.", "2 min"), and "now" in each language.
 */
class AgeText(private val context: Context) {
    private val locale = context.resources.configuration.locales[0]
    private val units = MeasureFormat.getInstance(locale, MeasureFormat.FormatWidth.NARROW)
    private val relative = RelativeDateTimeFormatter.getInstance(
        ULocale.forLocale(locale),
        null,
        RelativeDateTimeFormatter.Style.NARROW,
        DisplayContext.CAPITALIZATION_FOR_STANDALONE,
    )

    fun of(age: Age): String =
        when (age) {
            Age.Now -> relative.format(RelativeDateTimeFormatter.Direction.PLAIN, RelativeDateTimeFormatter.AbsoluteUnit.NOW)
            is Age.Minutes -> units.format(Measure(age.count, MeasureUnit.MINUTE))
            is Age.Hours -> units.format(Measure(age.count, MeasureUnit.HOUR))
            is Age.Days -> units.format(Measure(age.count, MeasureUnit.DAY))
            // The day and month this year, the full date before it (`formatAge`).
            is Age.On -> DateUtils.formatDateTime(
                context,
                age.at,
                DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or
                    if (yearOf(age.at) == yearOf(System.currentTimeMillis())) DateUtils.FORMAT_NO_YEAR else DateUtils.FORMAT_SHOW_YEAR,
            )
        }

    fun seconds(count: Int): String = units.format(Measure(count, MeasureUnit.SECOND))

    /**
     * How long a running turn has gone, in its two largest units with the second left off when it is nothing
     * ("4m 5s", "2h", "1d 3h"): the web's `formatElapsed`, as CLDR spells a duration. [most] of one says the largest
     * alone ("45s", "28m", "2h"), as a card's corner does.
     */
    fun elapsed(seconds: Long, most: Int = 2): String {
        var left = maxOf(0L, seconds)
        val amounts = SPAN.map { (unit, size) ->
            val amount = left / size
            left -= amount * size
            unit to amount
        }
        val first = amounts.indexOfFirst { it.second > 0 }
        if (first == -1) return units.format(Measure(0, MeasureUnit.SECOND))
        val shown = amounts.drop(first).take(most).filterIndexed { index, (_, amount) -> index == 0 || amount > 0 }
        return units.formatMeasures(*shown.map { (unit, amount) -> Measure(amount, unit) }.toTypedArray())
    }

    /**
     * When what is booked in a chat goes, as the web's card says it: "sends 14:05", "sends Mon 23:56", "sends after Add
     * Stripe checkout lands". Always the time itself, not the minutes to it: a conversation's strip has no clock to count them.
     */
    fun booked(booked: Booked, now: Long): String {
        val at = booked.at?.toLong()
        if (at == null) {
            val title = booked.after?.let(::other)
            val said = if (booked.turn) R.string.chat_chat_held_sends_after_turn else R.string.chat_chat_held_sends_after
            return context.getString(said, title ?: context.getString(R.string.chat_send_later_another_agent))
        }
        if (at <= now) return context.getString(R.string.chat_chat_held_sends_shortly)
        return context.getString(R.string.agents_agent_card_sends, clock(at, now))
    }

    /** Another agent's title in a line about this one, cut to what it has room for. */
    fun other(title: String): String = if (title.length > OTHER_TITLE) "${title.take(OTHER_TITLE - 1).trimEnd()}…" else title

    /** A moment ahead: "14:05" today, "Mon 23:56" within the week, "12 Jan 09:00" past it. */
    fun clock(at: Long, now: Long): String {
        val day = when {
            DateUtils.isToday(at) -> 0
            at - now < WEEKDAY_HORIZON -> DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY
            else -> DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_NO_YEAR
        }
        return DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_TIME or day)
    }

    private fun yearOf(at: Long): Int = java.util.Calendar.getInstance().apply { timeInMillis = at }.get(java.util.Calendar.YEAR)

    private companion object {
        /** The most of another agent's title a line about this one spells. */
        const val OTHER_TITLE = 24
        /** Past it a weekday could be either week's. */
        const val WEEKDAY_HORIZON = 7 * DateUtils.DAY_IN_MILLIS
        val SPAN = listOf(MeasureUnit.DAY to 86_400L, MeasureUnit.HOUR to 3_600L, MeasureUnit.MINUTE to 60L, MeasureUnit.SECOND to 1L)
    }
}
