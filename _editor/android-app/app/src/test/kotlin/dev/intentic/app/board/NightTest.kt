package dev.intentic.app.board

import dev.intentic.app.core.NightHours
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

/** What the board's moon says, pinned on the web's own cases (`boardNight.test.ts`). */
class NightTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    private fun hours(on: Boolean = false, from: String = "23:00", to: String = "07:00", since: String? = null, zone: String = "UTC") =
        NightHours(on = on, from = from, to = to, defer = false, asleepSince = since?.let { at(it).toDouble() }, timezone = zone)

    @Test
    fun byDayItOffersANightUntilTheNextMorning() {
        assertEquals(BoardNight.Day(at("2026-11-05T07:00:00Z")), BoardNight.of(hours(), at("2026-11-04T21:40:00Z")))
        // Past this morning's end, the morning offered is tomorrow's.
        assertEquals(BoardNight.Day(at("2026-11-06T07:00:00Z")), BoardNight.of(hours(), at("2026-11-05T09:00:00Z")))
    }

    @Test
    fun aNightBegunByHandLastsUntilTheMorningThenItIsDay() {
        val begun = hours(since = "2026-11-04T21:40:00Z")
        assertEquals(BoardNight.Hand(at("2026-11-05T07:00:00Z"), at("2026-11-04T21:40:00Z")), BoardNight.of(begun, at("2026-11-05T02:00:00Z")))
        assertEquals(false, BoardNight.of(begun, at("2026-11-05T07:00:00Z")).lit)
        // Stamped a little ahead of this clock, it has begun already.
        assertEquals(true, BoardNight.of(hours(since = "2026-11-04T21:40:30Z"), at("2026-11-04T21:40:00Z")) is BoardNight.Hand)
    }

    @Test
    fun insideTheOwnersHoursItIsTheirNightEvenOneBegunByHandBeforeThem() {
        val both = hours(on = true, since = "2026-11-04T21:40:00Z")
        assertEquals(BoardNight.Hours(at("2026-11-05T07:00:00Z")), BoardNight.of(both, at("2026-11-04T23:30:00Z")))
        assertEquals(true, BoardNight.of(both, at("2026-11-04T22:00:00Z")) is BoardNight.Hand)
    }

    @Test
    fun theMorningIsTheSandboxClocksAndAnUnknownZoneIsUtc() {
        // 07:00 in Warsaw is 06:00 UTC in November.
        assertEquals(at("2026-11-05T06:00:00Z"), BoardNight.of(hours(zone = "Europe/Warsaw"), at("2026-11-04T21:40:00Z")).until)
        assertEquals(at("2026-11-05T07:00:00Z"), BoardNight.of(hours(zone = "Mars/Olympus"), at("2026-11-04T21:40:00Z")).until)
    }

    @Test
    fun theMoonChangesByItselfAtTheMorningOrWhenTheHoursBegin() {
        assertEquals(at("2026-11-04T23:00:00Z"), BoardNight.nextChange(hours(on = true), at("2026-11-04T21:40:00Z")))
        assertEquals(at("2026-11-05T07:00:00Z"), BoardNight.nextChange(hours(on = true), at("2026-11-04T23:30:00Z")))
        assertNull(BoardNight.nextChange(hours(), at("2026-11-04T21:40:00Z")))
    }
}
