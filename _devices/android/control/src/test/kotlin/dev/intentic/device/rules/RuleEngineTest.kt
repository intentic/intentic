package dev.intentic.device.rules

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RuleEngineTest {
    private val clock = FakeClock("2026-12-21T12:00") // a Monday
    private val never = setOf(DIALLER, HOME)
    private var saved: String? = null

    private fun engine(vararg rules: JSONObject, exceptions: List<JSONObject> = emptyList(), usage: Boolean = false): RuleEngine =
        RuleEngine(clock, saved).also {
            it.never = never
            it.screen(true)
            hold(it, *rules, exceptions = exceptions, usage = usage)
        }

    private fun hold(engine: RuleEngine, vararg rules: JSONObject, exceptions: List<JSONObject> = emptyList(), usage: Boolean = false) {
        val policy = PolicyJson.parse(Sent.policy(1, *rules, exceptions = exceptions))
        engine.hold(policy.rules, policy.exceptions, usage)
    }

    private fun RuleEngine.closes(pkg: String, blind: Boolean = false): Closure? = closing(pkg, tick(blind).closures)

    private fun RuleEngine.feed(pkg: String, seconds: Int, every: Int = 5): Int {
        var filled = 0
        repeat(seconds / every) {
            clock.pass(every * 1_000L)
            if (scrolled(pkg)) filled += 1
        }
        return filled
    }

    private fun limit(minutes: Int, act: String = "stop", vararg days: Int) =
        Sent.rule("limit", "video", Sent.apps(VIDEO, FEED), act) {
            put("minutes", minutes)
            if (days.isNotEmpty()) put("days", org.json.JSONArray(days.toList()))
        }

    private fun night(vararg days: Int) =
        Sent.rule("hours", "night", Sent.every(MUSIC)) {
            put("from", "21:30").put("to", "07:00")
            if (days.isNotEmpty()) put("days", org.json.JSONArray(days.toList()))
        }

    private fun streak(minutes: Int = 20, rest: Int = 15, act: String = "stop") =
        Sent.rule("streak", "feeds", Sent.apps(FEED, VIDEO), act) { put("minutes", minutes).put("rest", rest) }

    // --- apps closed for a while ---------------------------------------------------------------------------------------------

    private fun once(engine: RuleEngine, from: String, until: String, exceptions: List<JSONObject> = emptyList()) =
        PolicyJson.parse(Sent.policy(1, exceptions = exceptions, closures = listOf(Sent.closure(Sent.apps(FEED), clock.millis(from), clock.millis(until))))).let { engine.hold(it.held, it.exceptions, false) }

    @Test
    fun `apps closed for a while close and open when they were to, asked for or not`() {
        val engine = engine()
        once(engine, "2026-12-21T12:05", "2026-12-21T13:05")
        assertNull(engine.closes(FEED))
        assertEquals("woken when they close", 5 * 60_000L, engine.tick().nextInMs)
        clock.minutes(5)
        assertEquals(clock.millis("2026-12-21T13:05"), engine.closes(FEED)!!.until)
        assertNull(engine.closes(VIDEO))
        assertEquals("and when they open", 60 * 60_000L, engine.tick().nextInMs)
        engine.front(FEED)
        assertEquals("closure", engine.tick().met.single().rule.term.kind)
        assertTrue("met once", engine.tick().met.isEmpty())
        clock.minutes(60)
        assertNull(engine.closes(FEED))
        assertNull(engine.tick().nextInMs)
    }

    @Test
    fun `no clock that is moved opens them early, keeps them longer or brings them back`() {
        val engine = engine()
        once(engine, "2026-12-21T12:05", "2026-12-21T13:05")
        // Past the end before it began: it begins, and is not sat out by that.
        clock.set("2026-12-21T18:00")
        assertEquals(clock.millis("2026-12-21T19:00"), engine.closes(FEED)!!.until)
        clock.minutes(20)
        assertNotNull(engine.closes(FEED))
        clock.set("2026-12-22T08:00")
        assertNotNull("twenty minutes in, whatever the clock says", engine.closes(FEED))
        clock.set("2026-12-21T12:00")
        assertNotNull(engine.closes(FEED))
        clock.minutes(41)
        assertNull(engine.closes(FEED))
        clock.set("2026-12-21T12:10")
        assertNull("over is over", engine.closes(FEED))
    }

    @Test
    fun `a closure stands across a restart, and one that began while the phone was off counts from when it was to begin`() {
        val engine = engine()
        once(engine, "2026-12-21T12:05", "2026-12-21T13:05")
        clock.minutes(15)
        assertNotNull(engine.closes(FEED))
        saved = engine.save()
        clock.reboot(20 * 60_000)
        val after = engine()
        once(after, "2026-12-21T12:05", "2026-12-21T13:05")
        assertEquals(clock.millis("2026-12-21T13:05"), after.closes(FEED)!!.until)
        clock.minutes(31)
        assertNull(after.closes(FEED))

        saved = null
        val late = engine()
        once(late, "2026-12-21T12:30", "2026-12-21T13:10")
        assertEquals("heard of at 13:06", clock.millis("2026-12-21T13:10"), late.closes(FEED)!!.until)
    }

    @Test
    fun `more time lifts a closure as it lifts a rule`() {
        val engine = engine()
        once(engine, "2026-12-21T12:00", "2026-12-21T13:00", listOf(Sent.exception("c1", clock.millis("2026-12-21T12:10"), clock.millis("2026-12-21T12:20"))))
        assertNotNull(engine.closes(FEED))
        clock.minutes(11)
        assertNull(engine.closes(FEED))
        clock.minutes(10)
        assertEquals(clock.millis("2026-12-21T13:00"), engine.closes(FEED)!!.until)
    }

    // --- block and the apps a rule is about ------------------------------------------------------------------------------------

    @Test
    fun `block closes its apps for as long as the rule stands, and no others`() {
        val engine = engine(Sent.rule("block", "no-shop", Sent.apps(SHOP)))
        assertNotNull(engine.closes(SHOP))
        assertNull("no end of its own", engine.closes(SHOP)!!.until)
        assertNull(engine.closes(VIDEO))
    }

    @Test
    fun `a rule over every app still never closes what a phone cannot be without`() {
        val engine = engine(Sent.rule("block", "all", Sent.every()))
        assertNotNull(engine.closes(VIDEO))
        assertNull(engine.closes(DIALLER))
        assertNull(engine.closes(HOME))
        // Not even one that names it.
        hold(engine, Sent.rule("block", "calls", Sent.apps(DIALLER)))
        assertNull(engine.closes(DIALLER))
        engine.front(DIALLER)
        assertTrue(engine.tick().met.isEmpty())
    }

    @Test
    fun `opening a blocked app is met once, however often it is tried in the same few minutes`() {
        val engine = engine(Sent.rule("block", "no-shop", Sent.apps(SHOP)))
        engine.front(SHOP)
        assertEquals(SHOP, engine.tick().met.single().pkg)
        repeat(5) {
            engine.front(null)
            clock.minutes(1)
            engine.front(SHOP)
            assertTrue(engine.tick().met.isEmpty())
        }
        engine.front(null)
        clock.minutes(11)
        engine.front(SHOP)
        assertEquals("a try much later is another", 1, engine.tick().met.size)
    }

    @Test
    fun `a report rule on an app left open for hours is met when it was opened, not every ten minutes`() {
        val engine = engine(Sent.rule("block", "tell", Sent.apps(VIDEO), "report"))
        engine.front(VIDEO)
        assertEquals(1, engine.tick().met.size)
        repeat(3) {
            clock.minutes(45)
            assertTrue(engine.tick().met.isEmpty())
        }
        assertTrue("report closes nothing", engine.tick().closures.isEmpty())
    }

    @Test
    fun `a rule that is switched off holds nothing`() {
        val engine = engine(Sent.rule("block", "no-shop", Sent.apps(SHOP)) { put("enabled", false) })
        engine.front(SHOP)
        val verdict = engine.tick()
        assertTrue(verdict.closures.isEmpty() && verdict.met.isEmpty())
    }

    // --- hours -----------------------------------------------------------------------------------------------------------------

    @Test
    fun `a window across midnight closes from its start to its end the next morning`() {
        val engine = engine(night())
        clock.set("2026-12-21T21:29")
        assertNull(engine.closes(VIDEO))
        assertEquals("wakes for the start", 60_000L, engine.tick().nextInMs)
        clock.minutes(1)
        assertEquals(clock.millis("2026-12-22T07:00"), engine.closes(VIDEO)!!.until)
        assertNull("left out by the rule", engine.closes(MUSIC))
        clock.until("2026-12-22T06:59")
        assertNotNull(engine.closes(VIDEO))
        clock.minutes(1)
        assertNull("open at its end, not a minute after", engine.closes(VIDEO))
        assertEquals(clock.millis("2026-12-22T21:30") - clock.wall(), engine.tick().nextInMs)
    }

    @Test
    fun `the days of a window name the day it starts, so Sunday's night ends on Monday morning`() {
        val engine = engine(night(0, 1, 2, 3, 4)) // Sunday to Thursday
        clock.set("2026-12-25T06:00") // Friday morning: Thursday's window
        assertNotNull(engine.closes(VIDEO))
        clock.set("2026-12-25T22:00") // Friday night: no window
        assertNull(engine.closes(VIDEO))
        clock.set("2026-12-26T03:00")
        assertNull(engine.closes(VIDEO))
        clock.set("2026-12-27T21:30") // Sunday
        assertNotNull(engine.closes(VIDEO))
    }

    @Test
    fun `a window from a time to the same time is a whole day`() {
        val engine = engine(Sent.rule("hours", "day", Sent.apps(VIDEO)) { put("from", "08:00").put("to", "08:00").put("days", org.json.JSONArray(listOf(1))) })
        clock.set("2026-12-21T07:59")
        assertNull(engine.closes(VIDEO))
        clock.set("2026-12-22T07:59")
        assertNotNull(engine.closes(VIDEO))
        clock.set("2026-12-22T08:00")
        assertNull(engine.closes(VIDEO))
    }

    @Test
    fun `a window is met once, with the first app opened in it, and again the next night`() {
        val engine = engine(night())
        clock.set("2026-12-21T22:00")
        engine.front(VIDEO)
        assertEquals("night", engine.tick().met.single().rule.id)
        engine.front(FEED)
        assertTrue(engine.tick().met.isEmpty())
        clock.until("2026-12-22T00:30")
        engine.front(VIDEO)
        assertTrue("the same night after midnight", engine.tick().met.isEmpty())
        clock.until("2026-12-22T21:31")
        assertEquals(1, engine.tick().met.size)
    }

    @Test
    fun `a night the clock moves in is still from one clock time to the other`() {
        val engine = engine(night())
        // Europe/Warsaw goes from 02:00 to 03:00 on 2027-03-28 and from 03:00 back to 02:00 on 2027-10-31.
        clock.set("2027-03-27T21:30")
        assertEquals(clock.millis("2027-03-28T07:00"), engine.closes(VIDEO)!!.until)
        assertEquals("an hour shorter", (8.5 * 3_600_000).toLong(), engine.closes(VIDEO)!!.until!! - clock.wall())
        clock.set("2027-10-30T21:30")
        assertEquals("an hour longer", (10.5 * 3_600_000).toLong(), engine.closes(VIDEO)!!.until!! - clock.wall())
    }

    @Test
    fun `a window that starts at a time the clock skips starts when the clock goes on`() {
        val engine = engine(Sent.rule("hours", "gap", Sent.apps(VIDEO)) { put("from", "02:30").put("to", "05:00") })
        clock.set("2027-03-28T01:59")
        assertNull(engine.closes(VIDEO))
        clock.minutes(1) // 03:00
        assertNull(engine.closes(VIDEO))
        clock.minutes(30) // 03:30, which is where 02:30 went
        assertNotNull(engine.closes(VIDEO))
        assertEquals(clock.millis("2027-03-28T05:00"), engine.closes(VIDEO)!!.until)
    }

    // --- a day's limit -----------------------------------------------------------------------------------------------------------

    @Test
    fun `a limit counts all its apps together, only in front and only while the screen is on`() {
        val engine = engine(limit(60))
        engine.front(VIDEO)
        clock.minutes(30)
        engine.front(SHOP)
        clock.minutes(50)
        engine.front(FEED)
        clock.minutes(20)
        engine.screen(false)
        clock.minutes(90)
        engine.screen(true)
        assertNull("50 minutes so far", engine.closes(FEED))
        assertEquals("wakes when the rest is used up", 10 * 60_000L, engine.tick().nextInMs)
        clock.minutes(10)
        val verdict = engine.tick()
        assertEquals(60, verdict.met.single().minutes)
        assertEquals(clock.millis("2026-12-22T00:00"), engine.closing(VIDEO, verdict.closures)!!.until)
        assertNull(engine.closing(SHOP, verdict.closures))
        assertTrue("met once", engine.tick().met.isEmpty())
    }

    @Test
    fun `a limit starts over at local midnight, with use across it split between the days`() {
        val engine = engine(limit(60, "report"))
        clock.set("2026-12-21T23:30")
        engine.front(VIDEO)
        clock.minutes(50)
        val rule = engine.tick().let { PolicyJson.parse(Sent.policy(1, limit(60, "report"))).rules.single() }
        assertEquals(20 * 60_000L, engine.usedToday(rule))
        clock.minutes(39)
        assertTrue(engine.tick().met.isEmpty())
        clock.minutes(1)
        assertEquals(1, engine.tick().met.size)
        clock.until("2026-12-23T01:00")
        assertEquals("another day, met again", 1, engine.tick().met.size)
    }

    @Test
    fun `a clock moved years away and back finds today as it was, across a restart too`() {
        val engine = engine(limit(60))
        engine.front(VIDEO)
        clock.minutes(50)
        engine.tick()
        for (away in listOf("2023-11-14T22:13", "2031-01-01T09:00")) {
            clock.set(away)
            clock.minutes(5)
            engine.tick()
        }
        saved = engine.save()
        clock.set("2026-12-21T12:50")
        val again = engine(limit(60))
        again.front(VIDEO)
        clock.minutes(9)
        assertNull(again.closes(VIDEO))
        clock.minutes(1)
        assertNotNull(again.closes(VIDEO))
    }

    @Test
    fun `days pile up no further than a fortnight`() {
        val engine = engine(limit(60))
        engine.front(VIDEO)
        repeat(40) {
            clock.minutes(24 * 60)
            engine.tick()
        }
        assertEquals(14, JSONObject(engine.save()).getJSONObject("days").length())
    }

    @Test
    fun `time in what no rule counts is not reported either`() {
        val engine = engine(usage = true)
        engine.front(DIALLER)
        clock.minutes(30)
        engine.front(VIDEO)
        clock.minutes(10)
        engine.front(null)
        clock.until("2026-12-22T00:01")
        assertEquals(mapOf(VIDEO to 10 * 60_000L), engine.tick().finished.single().use)
    }

    @Test
    fun `a limit holds on its own days only`() {
        val engine = engine(limit(10, "stop", 1)) // Mondays
        engine.front(VIDEO)
        clock.minutes(11)
        assertNotNull(engine.closes(VIDEO))
        engine.front(null)
        clock.set("2026-12-22T12:00")
        engine.front(VIDEO)
        clock.minutes(60)
        assertNull(engine.closes(VIDEO))
    }

    @Test
    fun `a limit added later in the day knows what was already used, and one raised opens the app again`() {
        val engine = engine(Sent.rule("block", "other", Sent.apps(SHOP)))
        engine.front(VIDEO)
        clock.minutes(40)
        hold(engine, limit(30))
        assertNotNull(engine.closes(VIDEO))
        hold(engine, limit(60))
        assertNull(engine.closes(VIDEO))
        clock.minutes(20)
        assertEquals("the new limit is met in its own right", 1, engine.tick().met.size)
    }

    @Test
    fun `a clock set back gives no time back, and neither does a day visited twice`() {
        val engine = engine(limit(60))
        engine.front(VIDEO)
        clock.minutes(60)
        assertNotNull(engine.closes(VIDEO))
        clock.set("2026-12-21T01:00")
        clock.minutes(1)
        assertNotNull("the same day, earlier", engine.closes(VIDEO))
        clock.set("2026-12-22T09:00")
        clock.minutes(1)
        assertNull("a new day", engine.closes(VIDEO))
        clock.set("2026-12-21T13:00")
        assertNotNull("and back to the one that was used up", engine.closes(VIDEO))
        engine.front(null)
        clock.set("2026-12-20T13:00")
        engine.front(VIDEO)
        clock.minutes(59)
        assertNull("time runs forward however the clock was moved", engine.closes(VIDEO))
        clock.minutes(1.5)
        assertNotNull(engine.closes(VIDEO))
    }

    @Test
    fun `flying west past midnight finds the day it comes back to as it was left`() {
        clock.set("2026-12-21T23:00")
        val engine = engine(limit(30))
        engine.front(VIDEO)
        clock.minutes(30)
        engine.front(null)
        clock.minutes(60) // 00:30 on the 22nd
        assertNull(engine.closes(VIDEO))
        clock.where = java.time.ZoneId.of("America/New_York") // still the 21st there
        assertNotNull(engine.closes(VIDEO))
    }

    @Test
    fun `a day's use outlives a restart`() {
        val before = engine(limit(60))
        before.front(VIDEO)
        clock.minutes(45)
        saved = before.save()
        clock.reboot(10 * 60_000)
        val after = engine(limit(60))
        assertNull("nothing is in front until something is heard to be", after.inFront())
        after.front(FEED)
        clock.minutes(14)
        assertNull("the ten minutes it was off are nobody's use", after.closes(FEED))
        clock.minutes(1)
        assertNotNull(after.closes(FEED))
    }

    @Test
    fun `a save that was cut short is an empty one, not a crash`() {
        saved = """{"at":17,"days":{"2026-12-21":{"use":{"com.exa"""
        val engine = engine(limit(60))
        engine.front(VIDEO)
        clock.minutes(60)
        assertNotNull(engine.closes(VIDEO))
    }

    // --- exceptions --------------------------------------------------------------------------------------------------------------

    @Test
    fun `an exception lifts its rule until it ends, and what is used under it is not counted`() {
        val engine = engine(limit(60))
        engine.front(VIDEO)
        clock.minutes(60)
        assertNotNull(engine.closes(VIDEO))
        val until = clock.wall() + 15 * 60_000
        hold(engine, limit(60), exceptions = listOf(Sent.exception("video", clock.wall(), until)))
        assertNull(engine.closes(VIDEO))
        assertEquals("wakes for its end", 15 * 60_000L, engine.tick().nextInMs)
        clock.minutes(15)
        val verdict = engine.tick()
        assertNotNull(engine.closing(VIDEO, verdict.closures))
        assertTrue("the same day's limit is not met a second time", verdict.met.isEmpty())
        // The day's count stands where it stood: raising the limit leaves all of the raise.
        hold(engine, limit(70))
        assertNull(engine.closes(VIDEO))
        clock.minutes(9)
        assertNull(engine.closes(VIDEO))
        clock.minutes(1)
        assertNotNull(engine.closes(VIDEO))
    }

    @Test
    fun `an exception that starts or ends between two looks excuses only what was in it`() {
        val start = clock.wall()
        val engine = engine(limit(60), exceptions = listOf(Sent.exception("video", start + 10 * 60_000, start + 30 * 60_000)))
        engine.front(VIDEO)
        clock.minutes(79)
        assertNull("79 minutes in front, 20 of them excused", engine.closes(VIDEO))
        clock.minutes(1)
        assertNotNull(engine.closes(VIDEO))
    }

    @Test
    fun `an exception to one rule leaves another over the same app holding`() {
        val now = clock.wall()
        val engine = engine(limit(60), Sent.rule("block", "no-video", Sent.apps(VIDEO)), exceptions = listOf(Sent.exception("video", now, now + 60_000)))
        assertEquals("no-video", engine.closes(VIDEO)!!.rule.id)
    }

    @Test
    fun `setting the clock back does not make an exception last longer, or bring one back`() {
        val now = clock.wall()
        val engine = engine(Sent.rule("block", "video", Sent.apps(VIDEO)), exceptions = listOf(Sent.exception("video", now, now + 15 * 60_000)))
        engine.front(VIDEO)
        clock.minutes(10)
        assertNull(engine.closes(VIDEO))
        clock.set("2026-12-21T12:01")
        clock.minutes(4)
        assertNull("14 minutes of 15", engine.closes(VIDEO))
        clock.minutes(1)
        assertNotNull("its fifteen minutes are over whatever the clock says", engine.closes(VIDEO))
        saved = engine.save()
        clock.reboot(1_000)
        clock.set("2026-12-21T12:02")
        val after = engine(Sent.rule("block", "video", Sent.apps(VIDEO)), exceptions = listOf(Sent.exception("video", now, now + 15 * 60_000)))
        assertNotNull(after.closes(VIDEO))
    }

    // --- a streak -----------------------------------------------------------------------------------------------------------------

    @Test
    fun `scrolling without a break meets a streak at its minutes, and stop keeps its apps closed for the rest`() {
        val engine = engine(streak())
        engine.front(FEED)
        assertEquals(0, engine.feed(FEED, 20 * 60))
        assertEquals("the first scroll starts it, so twenty minutes are over one later", 1, engine.feed(FEED, 5))
        val verdict = engine.tick()
        assertEquals(20, verdict.met.single().minutes)
        assertEquals(clock.wall() + 15 * 60_000, engine.closing(VIDEO, verdict.closures)!!.until)
        clock.minutes(14)
        assertNotNull(engine.closes(FEED))
        clock.minutes(1)
        assertNull(engine.closes(FEED))
        assertEquals("scrolling starts from nothing again", 0, engine.feed(FEED, 19 * 60))
    }

    @Test
    fun `a pause longer than a breath ends a streak, a short video does not`() {
        val engine = engine(streak())
        engine.front(FEED)
        assertEquals("one scroll per 40-second video", 1, engine.feed(FEED, 21 * 60, every = 40))
        engine.tick()
        clock.minutes(20)
        engine.feed(FEED, 19 * 60)
        clock.pass(RuleEngine.BREATH_MS + 1_000)
        assertEquals("nineteen minutes and a break are not twenty", 0, engine.feed(FEED, 10 * 60))
    }

    @Test
    fun `the screen going off ends a streak at once`() {
        val engine = engine(streak())
        engine.front(FEED)
        engine.feed(FEED, 19 * 60)
        engine.screen(false)
        clock.pass(2_000)
        engine.screen(true)
        assertEquals(0, engine.feed(FEED, 19 * 60))
    }

    @Test
    fun `moving between a rule's own apps goes on with the streak, and a glance elsewhere is left out of it`() {
        val engine = engine(streak())
        engine.front(FEED)
        engine.feed(FEED, 10 * 60)
        engine.front(VIDEO)
        engine.feed(VIDEO, 5 * 60)
        engine.front(null)
        clock.pass(20_000)
        engine.front(MUSIC)
        clock.pass(10_000)
        engine.front(FEED)
        assertEquals("fifteen so far, the half minute away uncounted", 0, engine.feed(FEED, 5 * 60))
        assertEquals(1, engine.feed(FEED, 30))
    }

    @Test
    fun `a longer time in another app ends the streak`() {
        val engine = engine(streak())
        engine.front(FEED)
        engine.feed(FEED, 19 * 60)
        engine.front(MUSIC)
        clock.minutes(1)
        engine.front(FEED)
        assertEquals(0, engine.feed(FEED, 19 * 60))
    }

    @Test
    fun `writing and picking things out are not a streak, a few letters or taps are`() {
        val engine = engine(streak())
        engine.front(FEED)
        repeat(24) {
            engine.feed(FEED, 55)
            repeat(3) { engine.tapped(FEED) }
            repeat(5) { engine.typed(FEED) }
            clock.pass(5_000)
        }
        assertEquals("a like now and then and a word searched for", 1, engine.tick().met.size)
        clock.minutes(20)
        repeat(24) {
            engine.feed(FEED, 55)
            repeat(20) { engine.typed(FEED) }
        }
        repeat(24) {
            engine.feed(FEED, 55)
            repeat(15) { engine.tapped(FEED) }
        }
        assertTrue(engine.tick().met.isEmpty())
    }

    @Test
    fun `reminded of a streak, an hour without a break is three of them`() {
        val engine = engine(streak(act = "remind"))
        engine.front(FEED)
        assertEquals(3, engine.feed(FEED, 61 * 60))
        assertTrue(engine.tick().closures.isEmpty())
    }

    @Test
    fun `a rest is sat out across a restart, and a clock set forward does not end it`() {
        val engine = engine(streak())
        engine.front(FEED)
        engine.feed(FEED, 20 * 60 + 5)
        clock.minutes(5)
        clock.set("2026-12-21T18:00")
        assertNotNull("five of its fifteen minutes, whatever the clock says", engine.closes(FEED))
        saved = engine.save()
        clock.reboot(4 * 60_000)
        val after = engine(streak())
        assertEquals(6 * 60_000L, after.closes(FEED)!!.until!! - clock.wall())
        clock.minutes(6)
        assertNull(after.closes(FEED))
    }

    @Test
    fun `scrolling under an exception is not counted towards a streak`() {
        val now = clock.wall()
        val engine = engine(streak(), exceptions = listOf(Sent.exception("feeds", now, now + 30 * 60_000)))
        engine.front(FEED)
        assertEquals(0, engine.feed(FEED, 30 * 60))
        assertEquals(0, engine.feed(FEED, 19 * 60))
    }

    // --- with nothing hearing -----------------------------------------------------------------------------------------------------

    @Test
    fun `when nothing hears which app is in front, what has to be counted stays closed`() {
        val engine = engine(limit(60), streak().put("id", "feeds").put("apps", Sent.apps(SHOP)), Sent.rule("limit", "music", Sent.apps(MUSIC), "remind") { put("minutes", 5) })
        assertNull(engine.closes(VIDEO))
        assertTrue(engine.closes(VIDEO, blind = true)!!.unheard)
        assertTrue(engine.closes(SHOP, blind = true)!!.unheard)
        assertNull("a reminder never closes anything", engine.closes(MUSIC, blind = true))
        val now = clock.wall()
        hold(engine, limit(60), exceptions = listOf(Sent.exception("video", now, now + 60_000)))
        assertNull("time that was given is still given", engine.closes(VIDEO, blind = true))
    }

    @Test
    fun `what a person is told is when the app really opens`() {
        clock.set("2026-12-21T22:00")
        val engine = engine(limit(1), night())
        engine.front(VIDEO)
        clock.minutes(1)
        assertEquals("the night outlasts the day's limit", "night", engine.closes(VIDEO)!!.rule.id)
        hold(engine, limit(1), night(), Sent.rule("block", "no-video", Sent.apps(VIDEO)))
        assertEquals("no-video", engine.closes(VIDEO)!!.rule.id)
    }

    // --- a day's use ------------------------------------------------------------------------------------------------------------------

    @Test
    fun `a day is reported once, when it is over, with only what was used since it was asked for`() {
        val engine = engine()
        engine.front(VIDEO)
        clock.minutes(30)
        hold(engine, usage = true)
        clock.minutes(10)
        engine.front(FEED)
        clock.minutes(2)
        engine.front(null)
        assertTrue(engine.tick().finished.isEmpty())
        clock.until("2026-12-22T00:00")
        val day = engine.tick().finished.single()
        assertEquals("2026-12-21", day.date.toString())
        assertEquals(clock.millis("2026-12-22T00:00") - 1, day.endsAt)
        assertEquals(mapOf(VIDEO to 10 * 60_000L, FEED to 2 * 60_000L), day.use)
        assertTrue(engine.tick().finished.isEmpty())
        clock.set("2026-12-21T20:00")
        engine.front(VIDEO)
        clock.until("2026-12-22T00:00")
        assertTrue("the same day twice is one day", engine.tick().finished.isEmpty())
    }

    @Test
    fun `switching the report off before the day ends reports nothing of it`() {
        val engine = engine(usage = true)
        engine.front(VIDEO)
        clock.minutes(30)
        hold(engine)
        clock.until("2026-12-22T00:01")
        assertTrue(engine.tick().finished.isEmpty())
        assertFalse(engine.save().contains("\"told\":{\"$VIDEO"))
    }
}
