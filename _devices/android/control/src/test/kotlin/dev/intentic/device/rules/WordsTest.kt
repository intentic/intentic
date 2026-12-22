package dev.intentic.device.rules

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the phone's user reads before they accept anything. */
class WordsTest {
    private val words = Words { pkg -> pkg.substringAfterLast('.').replaceFirstChar { it.uppercase() } }

    private fun said(rule: JSONObject): String = words.sentence(PolicyJson.parse(Sent.policy(1, rule)).rules.single(), "Ada")

    private fun hours(act: String = "stop", vararg days: Int) = Sent.rule("hours", "h", Sent.every(MUSIC), act) {
        put("from", "21:30").put("to", "07:00")
        if (days.isNotEmpty()) put("days", JSONArray(days.toList()))
    }

    @Test
    fun `each rule is one sentence that says all it does`() {
        assertEquals("Shop is closed, always.", said(Sent.rule("block", "b", Sent.apps(SHOP))))
        assertEquals("Every app but Music is closed from 21:30 to 07:00.", said(hours()))
        assertEquals("Every app but Music is closed from 21:30 to 07:00 on Monday, Tuesday, Wednesday, Thursday and Sunday.", said(hours("stop", 0, 1, 2, 3, 4)))
        assertEquals("Every app but Music is closed from 21:30 to 07:00 on weekdays.", said(hours("stop", 1, 2, 3, 4, 5)))
        assertEquals("Feed and Video are closed after 1 hour 30 minutes a day, all of them together.", said(Sent.rule("limit", "l", Sent.apps(VIDEO, FEED)) { put("minutes", 90) }))
        assertEquals("Feed is closed for 15 minutes after 20 minutes of scrolling without a break.", said(Sent.rule("streak", "s", Sent.apps(FEED)) { put("minutes", 20) }))
        assertEquals("You are reminded when you scroll in Feed for 20 minutes without a break.", said(Sent.rule("streak", "s", Sent.apps(FEED), "remind") { put("minutes", 20) }))
        assertEquals("You are reminded when Feed was used for 1 hour in a day at weekends.", said(Sent.rule("limit", "l", Sent.apps(FEED), "remind") { put("minutes", 60).put("days", JSONArray(listOf(0, 6))) }))
        assertEquals("Ada is told when you open every app but Music from 21:30 to 07:00. Nothing is closed.", said(hours("report")))
    }

    @Test
    fun `everything that leaves the phone is listed`() {
        val notices = JSONObject().put("apps", Sent.every()).put("phrases", JSONArray(listOf("send me a photo")))
        val all = PolicyJson.parse(Sent.policy(1, hours(), managed = true, report = JSONObject().put("usage", true).put("apps", true).put("notices", notices)))
        val lines = words.reports(all)
        assertEquals(7, lines.size)
        assertTrue(lines[3], lines[3].startsWith("Notifications from every app that hold one of these phrases: \"send me a photo\"."))
        assertTrue(words.reports(PolicyJson.parse(Sent.policy(1))).isEmpty())
    }

    @Test
    fun `until is said as a person would, and never a minute early`() {
        val clock = FakeClock("2026-12-21T22:00")
        fun until(at: String) = Words.until(clock.millis(at), clock.wall(), clock.zone())
        assertEquals("until 23:15", until("2026-12-21T23:15"))
        assertEquals("until midnight", until("2026-12-22T00:00"))
        assertEquals("until tomorrow at 07:00", until("2026-12-22T07:00"))
        assertEquals("until Thursday at 07:00", until("2026-12-24T07:00"))
        assertEquals("until 22:16", Words.until(clock.wall() + 15 * 60_000 + 1, clock.wall(), clock.zone()))
        assertEquals("until the rule is changed", Words.until(null, clock.wall(), clock.zone()))
    }

    @Test
    fun `a manager starts a sentence, and an address is not respelled for it`() {
        assertEquals("Your sandbox's owner", Words.upper("your sandbox's owner"))
        assertEquals("ada@example.com", Words.upper("ada@example.com"))
    }

    @Test
    fun `what was reported about a closure that is over names the app, never its id`() {
        val met = JSONObject().put("kind", "rule_met").put("label", "Feed").put("rule", "c1").put("ruleKind", "closure")
        assertEquals("Feed was closed for a while.", words.signal(met) { null })
        val asked = JSONObject().put("kind", "time_asked").put("rule", "c1").put("minutes", 15).put("text", "One more lesson")
        assertEquals("You asked for 15 minutes more: \"One more lesson\".", words.signal(asked) { null })
    }
}
