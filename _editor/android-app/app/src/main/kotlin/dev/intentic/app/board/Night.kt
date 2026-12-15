package dev.intentic.app.board

import dev.intentic.app.core.NightHours
import java.util.Calendar
import java.util.TimeZone

/**
 * The night the board's moon says (redesign area 3b), the web's `boardNight` (`features/agents/night/boardNight.ts`)
 * over the hours the core read: three states, each with the morning it ends at as an instant, so the moon draws it on
 * the reader's own clock.
 * - [Hours]: inside the owner's night hours. Nothing to end here: they come back every evening.
 * - [Hand]: a night begun by hand whose morning has not come: one press takes it back.
 * - [Day]: neither; [until] is the morning a night begun now would end at.
 *
 * The hours are wall-clock times on the sandbox's clock, worked out with the phone's zone data as the web works them
 * out with the browser's (`Intl`): the core carries no zone database. Through `java.util`'s zones, which the system
 * keeps loaded, rather than `java.time`'s, whose first rules for a zone are built from ICU's while the board's first
 * frame waits.
 */
sealed interface BoardNight {
    val until: Long

    /** Night: the moon is lit. */
    val lit: Boolean get() = this !is Day

    data class Hours(override val until: Long) : BoardNight

    data class Hand(override val until: Long, val since: Long) : BoardNight

    data class Day(override val until: Long) : BoardNight

    companion object {
        /** The night at [at], epoch milliseconds. */
        fun of(hours: NightHours, at: Long): BoardNight {
            val zone = zoneOf(hours.timezone)
            if (hours.on && withinNight(hours.from, hours.to, zone, at)) return Hours(morningAfter(hours.to, zone, at))
            val since = hours.asleepSince?.toLong()
            val byHand = byHandUntil(hours.to, since, zone, at)
            if (byHand != null && since != null) return Hand(byHand, since)
            return Day(morningAfter(hours.to, zone, at))
        }

        /**
         * When the moon next changes by itself after [at]: a night's morning, or by day the evening the nightly hours
         * begin; null by day with the hours off.
         */
        fun nextChange(hours: NightHours, at: Long): Long? =
            when (val night = of(hours, at)) {
                is Day -> if (hours.on && hours.from != hours.to) morningAfter(hours.from, zoneOf(hours.timezone), at) else null
                else -> night.until
            }

        // An unset or unknown zone is UTC, as the daemon reads it (`asZone(settings.timezone) ?? UTC`): an id `java.util`
        // does not know reads as GMT, which is UTC's clock.
        private fun zoneOf(name: String): TimeZone = TimeZone.getTimeZone(name)

        private fun minutesOf(time: String): Int = time.substring(0, 2).toInt() * 60 + time.substring(3, 5).toInt()

        private fun calendar(zone: TimeZone, at: Long): Calendar = Calendar.getInstance(zone).apply { timeInMillis = at }

        private fun minuteIn(at: Long, zone: TimeZone): Int = calendar(zone, at).let { it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE) }

        // From `from` (inclusive) to `to` (exclusive), across midnight when `to` is the earlier; empty when they are one.
        private fun withinNight(from: String, to: String, zone: TimeZone, at: Long): Boolean {
            val start = minutesOf(from)
            val end = minutesOf(to)
            val now = minuteIn(at, zone)
            if (start == end) return false
            return if (start < end) now in start until end else now >= start || now < end
        }

        /**
         * The first instant after [at] that the zone's clock reads [time]; a time the clock skips that day (summer time
         * beginning) is read the lenient calendar's way, past the gap.
         */
        private fun morningAfter(time: String, zone: TimeZone, at: Long): Long {
            val minutes = minutesOf(time)
            val day = calendar(zone, at)
            fun on(days: Int): Long =
                (day.clone() as Calendar).apply {
                    add(Calendar.DAY_OF_MONTH, days)
                    set(Calendar.HOUR_OF_DAY, minutes / 60)
                    set(Calendar.MINUTE, minutes % 60)
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }.timeInMillis
            val today = on(0)
            return if (today > at) today else on(1)
        }

        // A press stamped this far ahead of the clock still counts (a fast clock where it was pressed); further is none.
        private const val STAMP_AHEAD_MS = 15 * 60_000L

        private fun byHandUntil(to: String, since: Long?, zone: TimeZone, at: Long): Long? {
            if (since == null || since - at > STAMP_AHEAD_MS) return null
            val morning = morningAfter(to, zone, since)
            return if (at < morning) morning else null
        }
    }
}
