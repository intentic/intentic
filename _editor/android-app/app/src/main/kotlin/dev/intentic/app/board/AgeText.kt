package dev.intentic.app.board

import android.content.Context
import android.icu.text.MeasureFormat
import android.icu.text.RelativeDateTimeFormatter
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.icu.util.ULocale
import android.icu.text.DisplayContext
import android.text.format.DateUtils

/**
 * An [Age] in words, and a wait in seconds, in the phone's language. The wording is CLDR's, through ICU, as the web's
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
     * ("4m 5s", "2h", "1d 3h"): the web's `formatElapsed`, as CLDR spells a duration.
     */
    fun elapsed(seconds: Long): String {
        var left = maxOf(0L, seconds)
        val amounts = SPAN.map { (unit, size) ->
            val amount = left / size
            left -= amount * size
            unit to amount
        }
        val first = amounts.indexOfFirst { it.second > 0 }
        if (first == -1) return units.format(Measure(0, MeasureUnit.SECOND))
        val shown = amounts.drop(first).take(2).filterIndexed { index, (_, amount) -> index == 0 || amount > 0 }
        return units.formatMeasures(*shown.map { (unit, amount) -> Measure(amount, unit) }.toTypedArray())
    }

    private fun yearOf(at: Long): Int = java.util.Calendar.getInstance().apply { timeInMillis = at }.get(java.util.Calendar.YEAR)

    private companion object {
        val SPAN = listOf(MeasureUnit.DAY to 86_400L, MeasureUnit.HOUR to 3_600L, MeasureUnit.MINUTE to 60L, MeasureUnit.SECOND to 1L)
    }
}
