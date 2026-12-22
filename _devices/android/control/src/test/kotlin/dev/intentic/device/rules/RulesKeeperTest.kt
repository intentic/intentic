package dev.intentic.device.rules

import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.protocol.RpcError
import dev.intentic.device.tools.NoticeRecord
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.Base64

class RulesKeeperTest {
    private val held = HeldPhone()
    private val keeper get() = held.keeper
    private val phone get() = held.phone
    private val clock get() = held.clock

    private val block = Sent.rule("block", "no-shop", Sent.apps(SHOP))
    private val limit = Sent.rule("limit", "video", Sent.apps(VIDEO)) { put("minutes", 60) }

    init {
        keeper.screen(true)
    }

    private fun manage(vararg rules: JSONObject, revision: Int = 1, owner: Boolean = true) {
        phone.ownsDevice = owner
        keeper.setRules(Sent.policy(revision, *rules, managed = true))
        assertTrue(keeper.accept(revision.toLong()))
    }

    private fun management(what: String): Int = held.signals("management").count { it.getString("what") == what }

    // --- a phone nobody manages --------------------------------------------------------------------------------------------------

    @Test
    fun `a closed app that comes to the front is sent away, told of once and named with its rule`() {
        keeper.setRules(Sent.policy(1, block))
        keeper.front(SHOP)
        assertEquals("no-shop", phone.away.single().rule.id)
        val met = held.signals().single()
        assertEquals("rule_met", met.getString("kind"))
        assertEquals("no-shop", met.getString("rule"))
        assertEquals("block", met.getString("ruleKind"))
        assertEquals("stop", met.getString("act"))
        assertEquals(SHOP, met.getString("package"))
        assertEquals("Shop", met.getString("label"))
        assertEquals("worth hearing now", 1, phone.urgent)
        assertTrue("nothing is suspended by an app that does not own the device", phone.closed.isEmpty())
        assertEquals("closed until the rule goes, not until it is left", "no-shop", keeper.closed(SHOP)!!.rule.id)
        assertNull(keeper.closed(VIDEO))
    }

    @Test
    fun `an app in use when its limit runs out is sent away then, and carries the minutes that met it`() {
        keeper.setRules(Sent.policy(1, limit))
        held.use(VIDEO, 59)
        assertTrue(phone.away.isEmpty())
        held.use(VIDEO, 1.1)
        assertEquals(VIDEO, phone.away.last().pkg)
        assertEquals(60, held.signals("rule_met").single().getInt("minutes"))
    }

    @Test
    fun `a reminder reminds and leaves the app open`() {
        keeper.setRules(Sent.policy(1, Sent.rule("streak", "feeds", Sent.apps(FEED), "remind") { put("minutes", 20) }))
        held.scroll(FEED, 21)
        assertEquals(listOf("You have been scrolling for 20 minutes without a break."), phone.reminders)
        assertTrue(phone.away.isEmpty())
        val met = held.signals("rule_met").single()
        assertEquals("streak/remind/20", "${met.getString("ruleKind")}/${met.getString("act")}/${met.getInt("minutes")}")
    }

    @Test
    fun `its user can switch the rules off and on, which the sandbox hears as closing lost and restored`() {
        keeper.setRules(Sent.policy(1, block))
        keeper.access(listening = true, notices = false)
        keeper.switchOff(true)
        keeper.front(SHOP)
        assertTrue(phone.away.isEmpty())
        assertEquals("none", keeper.facts().enforcement)
        assertEquals(listOf("access_lost/closing"), held.signals().map { "${it.getString("kind")}/${it.getString("what")}" })
        held.restart()
        keeper.setRules(Sent.policy(2, block))
        keeper.front(SHOP)
        assertTrue("a new policy does not switch them back on", phone.away.isEmpty())
        keeper.switchOff(false)
        assertEquals(SHOP, phone.away.single().pkg)
        assertEquals(1, held.signals("access_restored").size)
    }

    // --- apps closed for a while ---------------------------------------------------------------------------------------------------

    private val lesson = JSONObject().put("label", "Pick up the lesson").put("url", "https://example.com/3")

    private fun feedCloses(from: String = "2026-12-21T12:05", until: String = "2026-12-21T13:05") =
        Sent.closure(Sent.apps(FEED), clock.millis(from), clock.millis(until)) { put("why", "Ninety minutes today.").put("instead", lesson) }

    @Test
    fun `apps that will close are announced once with what to do instead, and close and open on time`() {
        manage()
        keeper.setRules(Sent.policy(2, managed = true, closures = listOf(feedCloses())))
        val said = phone.announced.single()
        assertEquals("Feed closes at 12:05", said.title)
        assertEquals("Ninety minutes today. Feed is closed from 12:05 until 13:05.", said.text)
        assertEquals(Instead("Pick up the lesson", "https://example.com/3", null), said.instead)
        assertFalse(said.quiet)
        assertTrue("the rules themselves did not change", phone.told.none { "rules" in it })
        assertEquals("c1", keeper.view().once.single().rule.id)
        held.use(FEED, 4)
        assertTrue(phone.closed.isEmpty())
        held.use(FEED, 2)
        assertEquals(setOf(FEED), phone.closed)
        assertEquals("c1", phone.away.first().rule.id)
        assertEquals("Feed is closed until 13:05. Ninety minutes today.", phone.explained)
        val met = held.signals("rule_met").single()
        assertEquals("c1/closure/stop", "${met.getString("rule")}/${met.getString("ruleKind")}/${met.getString("act")}")
        keeper.setRules(Sent.policy(3, block, managed = true, closures = listOf(feedCloses())))
        held.restart()
        assertEquals("said once", 1, phone.announced.size)
        assertEquals(setOf(FEED, SHOP), phone.closed)
        held.use(null, 60)
        assertEquals(setOf(SHOP), phone.closed)
        assertNull(phone.explained)
        assertTrue(keeper.view().once.isEmpty())
    }

    @Test
    fun `a closure called off opens its apps and says so quietly, and one already over says nothing`() {
        manage()
        keeper.setRules(Sent.policy(2, managed = true, closures = listOf(feedCloses("2026-12-21T12:00"), feedCloses("2026-12-21T10:00", "2026-12-21T11:00").put("id", "old"))))
        assertEquals("Feed is closed until 13:05", phone.announced.single().title)
        assertEquals(setOf(FEED), phone.closed)
        keeper.setRules(Sent.policy(3, managed = true, closures = emptyList()))
        assertTrue(phone.closed.isEmpty())
        val said = phone.announced.last()
        assertEquals("c1/Feed can be opened/true", "${said.id}/${said.title}/${said.quiet}")
        assertEquals(2, phone.announced.size)
    }

    @Test
    fun `on a phone nobody manages the switch that ends the rules ends a closure too`() {
        keeper.setRules(Sent.policy(1, closures = listOf(feedCloses("2026-12-21T12:00"))))
        keeper.front(FEED)
        assertEquals("c1", phone.away.single().rule.id)
        keeper.switchOff(true)
        assertNull(keeper.closed(FEED))
        assertTrue(keeper.view().once.isEmpty())
    }

    @Test
    fun `more time asked for a closure and given opens the app`() {
        manage()
        keeper.setRules(Sent.policy(2, managed = true, closures = listOf(feedCloses("2026-12-21T12:00"))))
        keeper.askTime("c1", 15, "one more song")
        assertEquals("c1", held.signals("time_asked").single().getString("rule"))
        keeper.setRules(Sent.policy(3, managed = true, closures = listOf(feedCloses("2026-12-21T12:00")), exceptions = listOf(Sent.exception("c1", clock.wall(), clock.wall() + 15 * 60_000))))
        assertTrue(phone.closed.isEmpty())
        assertEquals("More time: Feed can be opened until 12:15.", phone.told.last())
        held.use(null, 16)
        assertEquals(setOf(FEED), phone.closed)
    }

    @Test
    fun `what the manager reaches a phone with is told of when it goes, on a managed phone alone`() {
        keeper.setRules(Sent.policy(1, block))
        keeper.access(listening = true, notices = null, touching = true, notifying = true)
        keeper.access(listening = true, notices = null, touching = false, notifying = false)
        assertTrue(held.signals("access_lost").isEmpty())
        manage(block, revision = 2)
        keeper.access(listening = null, notices = null, touching = true, notifying = true)
        keeper.access(listening = null, notices = null, touching = null, notifying = false)
        keeper.access(listening = null, notices = null, touching = false, notifying = true)
        assertEquals(listOf("notifying", "touching"), held.signals("access_lost").map { it.getString("what") })
        assertEquals(listOf("notifying"), held.signals("access_restored").map { it.getString("what") })
    }

    // --- the policy ----------------------------------------------------------------------------------------------------------------

    @Test
    fun `a policy that cannot be read is refused whole, and the one held goes on holding`() {
        keeper.setRules(Sent.policy(3, block))
        val bad = Sent.policy(4, Sent.rule("block", "more", Sent.apps(VIDEO)), Sent.rule("limit", "broken", Sent.apps(FEED)) { put("minutes", "sixty") })
        try {
            keeper.setRules(bad)
            fail("a limit of \"sixty\" was accepted")
        } catch (refused: RpcError) {
            assertEquals(PhoneWire.Error.INVALID_PARAMS, refused.code)
            assertTrue(refused.message!!, refused.message!!.contains("kept the rules it had") && refused.message!!.contains("minutes"))
        }
        assertEquals(3, keeper.facts().revision)
        assertNotNull(keeper.closed(SHOP))
        assertNull(keeper.closed(VIDEO))
    }

    @Test
    fun `an older policy that arrives late changes nothing, and the same one again is harmless`() {
        keeper.setRules(Sent.policy(5, block))
        keeper.setRules(Sent.policy(4))
        assertEquals(5, keeper.facts().revision)
        assertNotNull(keeper.closed(SHOP))
        val said = phone.told.size
        repeat(3) { keeper.setRules(Sent.policy(5, block)) }
        assertEquals("told once that the rules changed", said, phone.told.size)
        assertNotNull(keeper.closed(SHOP))
    }

    @Test
    fun `rules, use and what was closed all outlive a restart`() {
        manage(block, limit)
        held.use(VIDEO, 50)
        keeper.screen(false)
        assertEquals(setOf(SHOP), phone.closed)
        held.restart()
        assertEquals("accepted", keeper.facts().management)
        assertEquals(setOf(SHOP), phone.closed)
        held.use(VIDEO, 10.1)
        assertEquals(setOf(SHOP, VIDEO), phone.closed)
    }

    @Test
    fun `more time that was given opens the app, tells the person, and closes it again when it is over`() {
        manage(limit)
        held.use(VIDEO, 61)
        assertEquals(setOf(VIDEO), phone.closed)
        keeper.askTime("video", 15, "  the end of the film ")
        val asked = held.signals("time_asked").single()
        assertEquals("video/15/the end of the film", "${asked.getString("rule")}/${asked.getInt("minutes")}/${asked.getString("text")}")
        val now = clock.wall()
        keeper.setRules(Sent.policy(2, limit, managed = true, exceptions = listOf(Sent.exception("video", now, now + 15 * 60_000))))
        assertTrue(phone.closed.isEmpty())
        assertTrue(phone.told.last(), phone.told.last().startsWith("More time:"))
        held.use(VIDEO, 15.1)
        assertEquals(setOf(VIDEO), phone.closed)
    }

    // --- being managed -------------------------------------------------------------------------------------------------------------

    @Test
    fun `a managed policy does nothing until somebody accepts it on the phone`() {
        keeper.setRules(Sent.policy(1, Sent.rule("block", "mine", Sent.apps(MUSIC))))
        phone.ownsDevice = true
        keeper.setRules(Sent.policy(2, block, managed = true, report = JSONObject().put("usage", true).put("apps", true)))
        assertEquals("Ada", phone.asking)
        assertEquals("pending", keeper.facts().management)
        assertEquals("the phone has it, and nobody answered", 2, keeper.facts().revision)
        assertEquals("managed", keeper.facts().enforcement)
        keeper.front(SHOP)
        keeper.appsChanged()
        assertTrue(phone.closed.isEmpty() && phone.away.isEmpty() && !phone.locked)
        assertTrue(held.signals().isEmpty())
        assertNull("nothing keeps the pairing yet", keeper.keepsPairing(null))
        assertNotNull("what held before still does", keeper.closed(MUSIC))
        held.restart()
        assertEquals("asked again after a restart", "Ada", phone.asking)

        assertTrue(keeper.accept(2))
        assertNull(phone.asking)
        assertEquals(setOf(SHOP), phone.closed)
        assertTrue(phone.locked)
        assertEquals("accepted", keeper.facts().management)
        assertEquals(1, management("accepted"))
        assertNull(keeper.closed(MUSIC))
    }

    @Test
    fun `declined holds nothing, and only a later request asks again`() {
        phone.ownsDevice = true
        keeper.setRules(Sent.policy(1, block, managed = true))
        keeper.decline()
        assertEquals("declined", keeper.facts().management)
        assertEquals(1, management("declined"))
        repeat(2) { keeper.setRules(Sent.policy(1, block, managed = true)) }
        held.restart()
        keeper.setRules(Sent.policy(1, block, managed = true))
        assertEquals("declined", keeper.facts().management)
        assertNull(phone.asking)
        assertTrue(phone.closed.isEmpty() && !phone.locked)
        keeper.setRules(Sent.policy(3, block, managed = true))
        assertEquals("pending", keeper.facts().management)
        assertEquals("Ada", phone.asking)
    }

    @Test
    fun `the sandbox taking its request back leaves nothing to answer`() {
        keeper.setRules(Sent.policy(1, block, managed = true))
        keeper.setRules(Sent.policy(2))
        assertNull(phone.asking)
        assertEquals("none", keeper.facts().management)
        assertFalse(keeper.accept(1))
        assertEquals("none", keeper.facts().management)
    }

    @Test
    fun `accepting covers what was read, not what arrived while it was being read`() {
        keeper.setRules(Sent.policy(1, limit, managed = true))
        keeper.setRules(Sent.policy(2, block, limit, managed = true))
        assertFalse(keeper.accept(1))
        assertEquals("pending", keeper.facts().management)
        assertEquals("still asked, about the newer one", "Ada", phone.asking)
        assertNull(keeper.closed(SHOP))
        assertTrue(keeper.accept(2))
        assertNotNull(keeper.closed(SHOP))
    }

    @Test
    fun `while managed, a changed policy holds at once and the person is told`() {
        manage(block)
        phone.told.clear()
        keeper.setRules(Sent.policy(2, limit, managed = true))
        assertTrue(phone.closed.isEmpty())
        assertTrue(phone.told.single().contains("Ada changed what this phone is held to"))
        keeper.setRules(Sent.policy(3, limit, managed = true))
        assertEquals("the same rules again are no change", 1, phone.told.size)
    }

    @Test
    fun `while managed the pairing stays with its sandbox, and rules cannot be switched off`() {
        manage(block)
        assertTrue(keeper.keepsPairing(null)!!.contains("Ada"))
        assertNotNull(keeper.keepsPairing("https://other.example"))
        assertNull("the same sandbox may pair it anew", keeper.keepsPairing("https://box.example"))
        keeper.switchOff(true)
        assertEquals(setOf(SHOP), phone.closed)
    }

    @Test
    fun `an app installed again, or for the first time, is closed too`() {
        manage(Sent.rule("block", "all", Sent.every(MUSIC)))
        assertEquals(setOf(VIDEO, FEED, SHOP), phone.closed)
        phone.closed -= SHOP // Android forgets that an app was closed when it is removed.
        phone.openable += "com.example.fresh"
        keeper.appsChanged()
        assertEquals(setOf(VIDEO, FEED, SHOP, "com.example.fresh"), phone.closed)
    }

    @Test
    fun `an owner phone that nobody hears for closes what it cannot count, and opens it when it hears again`() {
        manage(block, limit)
        keeper.access(listening = true, notices = false)
        assertEquals(setOf(SHOP), phone.closed)
        phone.hears = false
        keeper.apply()
        keeper.access(listening = false, notices = false)
        assertEquals(setOf(SHOP, VIDEO), phone.closed)
        assertTrue(keeper.closed(VIDEO)!!.unheard)
        assertEquals("closing still works: Android does it", listOf("watching"), held.signals("access_lost").map { it.getString("what") })
        phone.hears = true
        keeper.apply()
        keeper.access(listening = true, notices = false)
        assertEquals(setOf(SHOP), phone.closed)
        assertEquals(listOf("watching"), held.signals("access_restored").map { it.getString("what") })
    }

    @Test
    fun `without owning the device, losing the service is losing both, and access never given is not lost`() {
        phone.hears = false
        manage(block, owner = false)
        keeper.access(listening = false, notices = false)
        assertTrue(held.signals("access_lost").isEmpty())
        assertEquals("none", keeper.facts().enforcement)
        phone.hears = true
        keeper.access(listening = true, notices = false)
        assertTrue("first time on, not restored", held.signals("access_restored").isEmpty())
        assertEquals("basic", keeper.facts().enforcement)
        phone.hears = false
        keeper.access(listening = false, notices = false)
        keeper.access(listening = false, notices = false)
        assertEquals(listOf("watching", "closing"), held.signals("access_lost").map { it.getString("what") })
    }

    // --- letting go -----------------------------------------------------------------------------------------------------------------

    private fun assertFree() {
        assertTrue("nothing closed", phone.closed.isEmpty())
        assertFalse("nothing locked", phone.locked)
        assertFalse("the device given back", phone.ownsDevice)
        assertNull(keeper.keepsPairing(null))
    }

    @Test
    fun `the sandbox lets go, and the rules stay as the user's own`() {
        manage(block)
        keeper.setRules(Sent.policy(2, block))
        assertFree()
        assertTrue("named, though it is no longer theirs", phone.told.any { it == "This phone is no longer managed: Ada let it go. Nothing stays closed or blocked." })
        assertEquals("none", keeper.facts().management)
        assertNotNull(keeper.closed(SHOP))
        keeper.switchOff(true)
        assertNull(keeper.closed(SHOP))
    }

    @Test
    fun `a revoked pairing lets go of everything and forgets what it had to say`() {
        manage(block, limit)
        held.use(VIDEO, 61)
        val epoch = keeper.signals(JSONObject().put("after", 0)).getString("epoch")
        phone.paired = null
        keeper.forget()
        assertFree()
        assertEquals(0L, keeper.facts().revision)
        val after = keeper.signals(JSONObject().put("after", 0))
        assertEquals(0, after.getJSONArray("signals").length())
        assertTrue("another sandbox is never told this one's", after.getString("epoch") != epoch)
    }

    @Test
    fun `the recovery code lets go with no sandbox, and hearing the same policy again changes nothing`() {
        manage(block, limit, revision = 7)
        assertEquals(RulesKeeper.Release.Wrong, keeper.release("000000000000"))
        assertEquals(setOf(SHOP), phone.closed)
        assertEquals(RulesKeeper.Release.Done, keeper.release("4829 1507 3366"))
        assertFree()
        assertEquals(1, management("released"))
        for (revision in listOf(7, 6, 7)) {
            keeper.setRules(Sent.policy(revision, block, managed = true))
            assertEquals("declined", keeper.facts().management)
        }
        held.restart()
        keeper.setRules(Sent.policy(7, block, managed = true))
        assertTrue(phone.closed.isEmpty())
        // The sandbox heard: the same rules come back as the user's own, and wait for the user to want them.
        keeper.setRules(Sent.policy(8, block))
        assertNull(keeper.closed(SHOP))
        keeper.switchOff(false)
        assertNotNull(keeper.closed(SHOP))
        phone.ownsDevice = true
        keeper.setRules(Sent.policy(9, block, managed = true))
        assertEquals("a later request asks on the phone again", "pending", keeper.facts().management)
    }

    @Test
    fun `wrong codes are slowed down, across restarts, and the right one waits its turn too`() {
        manage(block)
        repeat(3) { assertEquals(RulesKeeper.Release.Wrong, keeper.release("1")) }
        assertEquals(RulesKeeper.Release.Wait(30_000), keeper.release(Sent.CODE))
        held.restart()
        clock.pass(29_000)
        assertTrue(keeper.release(Sent.CODE) is RulesKeeper.Release.Wait)
        clock.pass(1_000)
        assertEquals(RulesKeeper.Release.Wrong, keeper.release("2"))
        assertEquals(60_000L, keeper.releaseWait())
        clock.set("2026-12-20T12:00")
        assertEquals("a clock set back buys nothing", 60_000L, keeper.releaseWait())
        clock.set("2026-12-22T12:00")
        assertEquals(RulesKeeper.Release.Done, keeper.release(Sent.CODE))
    }

    @Test
    fun `a release that is cut short is finished when the phone starts again`() {
        manage(block)
        phone.dieDuringRelease = true
        try {
            keeper.setRules(Sent.policy(2))
            fail("the phone was meant to go off")
        } catch (off: IllegalStateException) {
            assertEquals(setOf(SHOP), phone.closed)
        }
        held.restart()
        assertFree()
        assertEquals("none", keeper.facts().management)
        assertEquals(2, phone.releases)
    }

    @Test
    fun `a managed phone whose policy became unreadable says so, and still takes the recovery code`() {
        for (left in listOf("{\"revision\":", "{\"revision\":7,\"managed\":true}")) {
            val held = HeldPhone()
            held.phone.ownsDevice = true
            held.keeper.setRules(Sent.policy(7, block, managed = true))
            assertTrue(held.keeper.accept(7))
            held.kv.putString("held", left)
            held.restart()
            assertEquals("accepted", held.keeper.facts().management)
            assertEquals("it holds none of what it was sent", 0L, held.keeper.facts().revision)
            assertTrue(held.phone.locked)
            assertTrue("still something to show and to release", held.keeper.view().any)
            assertEquals(RulesKeeper.Release.Wrong, held.keeper.release("000000000000"))
            assertEquals(RulesKeeper.Release.Done, held.keeper.release(Sent.CODE))
            assertFalse(held.phone.locked)
            assertFalse(held.phone.ownsDevice)
            assertEquals("declined", held.keeper.facts().management)
        }
    }

    @Test
    fun `the code is the one that came with the newest policy, and none is kept once the phone is let go`() {
        manage(block)
        val other = RecoveryHash(ByteArray(16) { 7 }, 100_000, ByteArray(32))
        val sent = JSONObject().put("salt", Base64.getEncoder().encodeToString(other.salt)).put("iterations", other.iterations).put("hash", Base64.getEncoder().encodeToString(other.hash))
        keeper.setRules(Sent.policy(2, block, managed = true).put("recovery", sent))
        assertEquals("the code before is no longer it", RulesKeeper.Release.Wrong, keeper.release(Sent.CODE))
        keeper.setRules(Sent.policy(3, block, managed = true))
        assertEquals(RulesKeeper.Release.Done, keeper.release(Sent.CODE))
        assertNull(held.kv.getString("recovery"))
    }

    @Test
    fun `being let go is heard even from a policy that cannot be read otherwise`() {
        fun unreadable(revision: Int) = Sent.policy(revision, block).put("report", "written for a newer app")
        fun refused(policy: JSONObject): String =
            try {
                keeper.setRules(policy)
                throw AssertionError("meant to be refused")
            } catch (error: RpcError) {
                assertEquals(PhoneWire.Error.INVALID_PARAMS, error.code)
                error.message!!
            }
        manage(block, revision = 5)
        assertTrue("an older one is no release", refused(unreadable(4)).contains("kept the rules it had"))
        assertTrue("nor is one with no revision", refused(unreadable(6).put("revision", "6")).contains("kept the rules it had"))
        assertTrue("nor is one that says nothing of it", refused(unreadable(6).put("managed", JSONObject.NULL)).contains("kept the rules it had"))
        assertEquals("accepted", keeper.facts().management)
        assertEquals(setOf(SHOP), phone.closed)
        assertTrue(refused(unreadable(5)).contains("Nobody manages this phone any more"))
        assertFree()
        assertEquals("none", keeper.facts().management)
        assertTrue(phone.told.any { it.startsWith("This phone is no longer managed: Ada let it go.") })
        // Asked, and then taken back in words this app cannot read: there is nothing left to answer.
        keeper.setRules(Sent.policy(8, block, managed = true))
        assertEquals("pending", keeper.facts().management)
        refused(unreadable(9))
        assertEquals("none", keeper.facts().management)
        assertNull(phone.asking)
        assertFalse(keeper.accept(8))
    }

    // --- losing power ---------------------------------------------------------------------------------------------------------------

    /** Runs [act] on a fresh phone once for every write it could lose power at, restarts it, and hands it to [check] with whether [act] got to its end. */
    private fun cutAnywhere(ready: HeldPhone.() -> Unit, act: HeldPhone.() -> Unit, check: HeldPhone.(at: String, whole: Boolean) -> Unit) {
        for (losesLast in listOf(false, true)) {
            var writes = 0
            do {
                val held = HeldPhone()
                held.phone.ownsDevice = true
                held.ready()
                held.kv.cutAfter(writes, losesLast)
                val whole = try {
                    held.act()
                    true
                } catch (off: PowerCut) {
                    false
                }
                held.restart()
                held.check("after $writes writes${if (losesLast) ", the last of them lost" else ""}", whole)
                writes += 1
            } while (!whole)
            assertTrue("something was cut", writes > 3)
        }
    }

    @Test
    fun `losing power while accepting leaves the question or the whole answer, never a phone that cannot be released`() {
        var asked = 0
        var accepted = 0
        cutAnywhere({ keeper.setRules(Sent.policy(3, block, managed = true)) }, { keeper.accept(3) }) { at, _ ->
            when (keeper.facts().management) {
                "pending" -> {
                    asked += 1
                    assertTrue(at, phone.closed.isEmpty() && !phone.locked)
                    assertEquals(at, "Ada", phone.asking)
                    assertTrue(at, keeper.accept(3))
                }
                "accepted" -> accepted += 1
                else -> fail("$at: ${keeper.facts().management}")
            }
            assertEquals(at, setOf(SHOP), phone.closed)
            assertTrue(at, phone.locked)
            assertEquals(at, 3L, keeper.facts().revision)
            assertNull(at, keeper.view().offered)
            assertTrue(at, signals("management").any { it.getString("what") == "accepted" })
            assertEquals(at, RulesKeeper.Release.Done, keeper.release(Sent.CODE))
            assertTrue(at, phone.closed.isEmpty() && !phone.locked && !phone.ownsDevice)
        }
        assertTrue("$asked asked again, $accepted finished", asked > 0 && accepted > 0)
    }

    @Test
    fun `losing power while the recovery code releases leaves a managed phone that takes it, or one that is let go and says so`() {
        var managed = 0
        var free = 0
        cutAnywhere(
            {
                keeper.setRules(Sent.policy(3, block, managed = true))
                assertTrue(keeper.accept(3))
            },
            { keeper.release(Sent.CODE) },
        ) { at, _ ->
            if (keeper.facts().management == "accepted") {
                managed += 1
                assertEquals(at, setOf(SHOP), phone.closed)
                assertEquals(at, RulesKeeper.Release.Done, keeper.release(Sent.CODE))
            } else {
                free += 1
            }
            assertTrue(at, phone.closed.isEmpty() && !phone.locked && !phone.ownsDevice)
            assertEquals(at, "declined", keeper.facts().management)
            assertTrue(at, signals("management").any { it.getString("what") == "released" })
            keeper.setRules(Sent.policy(3, block, managed = true))
            assertEquals("$at: the sandbox has not heard, and asks nothing again", "declined", keeper.facts().management)
        }
        assertTrue("$managed still managed, $free let go", managed > 0 && free > 0)
    }

    @Test
    fun `losing power while the sandbox lets go, or while declining, ends the same way once it is said again`() {
        cutAnywhere(
            {
                keeper.setRules(Sent.policy(3, block, managed = true))
                assertTrue(keeper.accept(3))
            },
            { keeper.setRules(Sent.policy(4)) },
        ) { at, _ ->
            keeper.setRules(Sent.policy(4))
            assertEquals(at, "none", keeper.facts().management)
            assertTrue(at, phone.closed.isEmpty() && !phone.locked && !phone.ownsDevice)
        }
        cutAnywhere({ keeper.setRules(Sent.policy(3, block, managed = true)) }, { keeper.decline() }) { at, _ ->
            keeper.setRules(Sent.policy(3, block, managed = true))
            if (keeper.facts().management == "pending") {
                assertNotNull("$at: it can still be answered", keeper.view().offered)
                keeper.decline()
            }
            assertEquals(at, "declined", keeper.facts().management)
            assertNull(at, keeper.view().offered)
            assertTrue(at, signals("management").any { it.getString("what") == "declined" })
        }
    }

    @Test
    fun `losing power while being asked is asked again when the sandbox is back`() {
        cutAnywhere({ keeper.setRules(Sent.policy(2, limit)) }, { keeper.setRules(Sent.policy(3, block, managed = true)) }) { at, _ ->
            assertTrue(at, phone.closed.isEmpty() && !phone.locked)
            keeper.setRules(Sent.policy(3, block, managed = true))
            assertEquals(at, "pending", keeper.facts().management)
            assertEquals(at, 3L, keeper.view().offered?.revision)
        }
    }

    @Test
    fun `a phone that starts with rules and no pairing lets go of them`() {
        manage(block)
        held.restart(paired = false)
        assertFree()
    }

    @Test
    fun `a release code on a phone nobody manages is nothing to check`() {
        keeper.setRules(Sent.policy(1, block))
        assertEquals(RulesKeeper.Release.NotManaged, keeper.release(Sent.CODE))
    }

    // --- pairing again --------------------------------------------------------------------------------------------------------------

    @Test
    fun `another sandbox starts from nothing, the same one counts its revisions afresh`() {
        keeper.setRules(Sent.policy(9, block))
        keeper.paired("https://box.example")
        assertNotNull("kept until the sandbox speaks", keeper.closed(SHOP))
        keeper.setRules(Sent.policy(1))
        assertNull(keeper.closed(SHOP))
        keeper.setRules(Sent.policy(2, block))
        keeper.paired("https://other.example")
        assertNull(keeper.closed(SHOP))
    }

    // --- reports -------------------------------------------------------------------------------------------------------------------

    @Test
    fun `a day's use is sent once, by name, the most used first, and waits for the next connection`() {
        keeper.setRules(Sent.policy(1, report = JSONObject().put("usage", true).put("apps", false)))
        held.use(FEED, 41.5)
        held.use(VIDEO, 90)
        held.use(null, 12 * 60)
        val day = held.signals().single()
        assertEquals("day_usage", day.getString("kind"))
        assertEquals("2026-12-21", day.getString("what"))
        assertEquals(clock.millis("2026-12-22T00:00") - 1, day.getLong("at"))
        assertEquals(listOf("Video 90.0", "Feed 41.5"), (0..1).map { day.getJSONArray("usage").getJSONObject(it) }.map { "${it.getString("label")} ${it.getDouble("minutes")}" })
        assertEquals(0, phone.urgent)
    }

    @Test
    fun `apps are told of from when that was asked for, also ones that came while nothing listened`() {
        keeper.appsChanged()
        keeper.setRules(Sent.policy(1, report = JSONObject().put("usage", false).put("apps", true)))
        keeper.appsChanged()
        assertTrue("what was there already is not news", held.signals().isEmpty())
        phone.installed = mapOf(FEED to "Feed", SHOP to "Shop")
        held.restart()
        keeper.appsChanged()
        assertEquals(setOf("app_installed Shop", "app_removed Video"), held.signals().map { "${it.getString("kind")} ${it.getString("label")}" }.toSet())
    }

    @Test
    fun `a notification leaves the phone only when it holds a phrase, and then only the words around it`() {
        val notices = JSONObject().put("apps", Sent.every(MUSIC)).put("phrases", org.json.JSONArray(listOf("send me a photo")))
        val report = JSONObject().put("usage", false).put("apps", false).put("notices", notices)
        fun posted(pkg: String, text: String, title: String = "Kim") = keeper.noticed(NoticeRecord("k", pkg, "Chat", title, text, clock.wall(), null))
        posted("com.example.chat", "Send me a photo")
        keeper.setRules(Sent.policy(1, report = report))
        posted("com.example.chat", "see you at six")
        posted(MUSIC, "send me a photo")
        assertTrue(held.signals().isEmpty())
        val long = "a".repeat(300) + " Hey, SEND me\n a photo please " + "b".repeat(300)
        posted("com.example.chat", long)
        posted("com.example.chat", long)
        val match = held.signals().single()
        assertEquals("notice_matched/Kim/send me a photo", "${match.getString("kind")}/${match.getString("title")}/${match.getString("phrase")}")
        assertEquals(NoticeMatcher.AROUND_CHARS, match.getString("text").length)
        assertTrue(match.getString("text").contains("SEND me a photo"))
        assertEquals(1, phone.urgent)
    }
}
