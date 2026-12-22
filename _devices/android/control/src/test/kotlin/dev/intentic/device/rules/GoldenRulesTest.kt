package dev.intentic.device.rules

import dev.intentic.device.JsonAssert
import dev.intentic.device.items
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.time.LocalTime
import java.util.Base64

/** The wire's own examples (_shared/sandbox-contract/golden/phone-wire.json), read by the code that holds a phone to them. */
class GoldenRulesTest {
    private val golden = JSONObject(File(requireNotNull(System.getProperty("intentic.golden.phoneWire")) { "the build passes the golden file's path" }).readText())

    private fun exchange(name: String): JSONObject = golden.getJSONArray("exchanges").items().map { it as JSONObject }.single { it.getString("name") == name }

    private val policy = exchange("setRules").getJSONObject("request").getJSONObject("params")

    @Test
    fun `the golden policy is read as what it says, one rule of each kind`() {
        val read = PolicyJson.parse(policy)
        assertEquals(8L, read.revision)
        assertTrue(read.managed)
        assertEquals("Ada", read.manager)
        assertEquals(
            listOf(
                Rule("no-shop", null, true, Apps(setOf("com.example.shop")), Act.STOP, Term.Block),
                Rule("night", null, true, Apps(null, setOf("com.example.music")), Act.STOP, Term.Hours(LocalTime.of(21, 30), LocalTime.of(7, 0), setOf(0, 1, 2, 3, 4))),
                Rule("video", "Video", true, Apps(setOf("com.example.video")), Act.STOP, Term.Limit(60, null)),
                Rule("feeds", null, true, Apps(setOf("com.example.feed", "com.example.video")), Act.REMIND, Term.Streak(20, 15)),
            ),
            read.rules,
        )
        assertEquals(RuleException("x1", "video", 1_760_000_000_000, 1_760_000_900_000, "manager", "finishing the film"), read.exceptions.single())
        assertEquals(Report(usage = true, apps = true, notices = NoticeWatch(Apps(null), listOf("send me a photo"))), read.report)
        assertTrue(read.unknown.isEmpty())
        assertEquals(
            listOf(
                Rule(
                    "c1", null, true, Apps(setOf("com.example.feed")), Act.STOP,
                    Term.Once(1_760_000_300_000, 1_760_003_900_000, true, "That is ninety minutes of feeds today.", Instead("Pick up the guitar lesson", "https://example.com/lessons/3", null)),
                ),
                Rule("c2", null, true, Apps(null, setOf("com.example.music")), Act.STOP, Term.Once(1_760_010_000_000, 1_760_013_600_000, false, null, Instead("Open Music", null, "com.example.music"))),
            ),
            read.closures,
        )
    }

    @Test
    fun `the golden recovery code is the golden hash, and no other code is`() {
        val example = golden.getJSONObject("recovery")
        val hash = RecoveryHash(Base64.getDecoder().decode(example.getString("salt")), example.getInt("iterations"), Base64.getDecoder().decode(example.getString("hash")))
        assertArrayEquals(hash.hash, PolicyJson.parse(policy).recovery!!.hash)
        assertTrue(Recovery.matches(example.getString("code"), hash))
        assertTrue("typed in groups, as it is written down", Recovery.matches(" 4829-1507 3366", hash))
        assertFalse(Recovery.matches("482915073367", hash))
        assertFalse(Recovery.matches("", hash))
    }

    @Test
    fun `the golden signals are what this phone would have sent, key for key`() {
        val expected = exchange("signals").getJSONObject("response").getJSONObject("result").getJSONArray("signals").items().map { it as JSONObject }
        val ours = listOf(
            Signal(SignalKind.RULE_MET, 1_760_000_100_000, "com.example.feed", "Feed", "feeds", "streak", "remind", 20),
            Signal(SignalKind.TIME_ASKED, 1_760_000_200_000, rule = "video", minutes = 15, text = "Two minutes left of the episode"),
            Signal(SignalKind.DAY_USAGE, 1_760_000_300_000, usage = listOf(Triple("com.example.feed", "Feed", 41.5))),
            Signal(SignalKind.RULE_MET, 1_760_000_310_000, "com.example.feed", "Feed", "c1", "closure", "stop"),
            Signal(SignalKind.ACCESS_LOST, 1_760_000_320_000, what = RulesKeeper.TOUCHING),
        )
        for ((index, signal) in ours.withIndex()) {
            JsonAssert.same(expected[index], signal.toJson(12L + index), "signal ${12 + index}")
        }
    }

    @Test
    fun `a rule or an act from a newer sandbox is left out and named, and the rest hold`() {
        val newer = JSONObject(policy.toString())
        newer.getJSONArray("rules")
            .put(JSONObject().put("kind", "location").put("id", "at-school").put("name", "At school").put("enabled", true).put("apps", Sent.every()).put("act", "stop").put("radius", 200))
            .put(Sent.rule("block", "grey", Sent.apps(VIDEO), "greyscale"))
        val read = PolicyJson.parse(newer.put("somethingNew", 1))
        assertEquals(4, read.rules.size)
        assertEquals(listOf("At school", "grey"), read.unknown)
    }

    @Test
    fun `what the contract leaves out has its default`() {
        val rule = JSONObject().put("kind", "streak").put("id", "feeds").put("apps", Sent.apps(FEED)).put("minutes", 20)
        val read = PolicyJson.parse(Sent.policy(0, rule, report = JSONObject()))
        assertEquals(Rule("feeds", null, true, Apps(setOf(FEED)), Act.STOP, Term.Streak(20, 15)), read.rules.single())
        assertTrue(read.report.nothing)
        assertTrue(read.closures.isEmpty())
    }

    @Test
    fun `anything else that is not what the contract says refuses the whole policy`() {
        fun broken(what: String, change: JSONObject.() -> Unit) {
            val bad = JSONObject(policy.toString()).apply(change)
            try {
                PolicyJson.parse(bad)
                fail("accepted: $what")
            } catch (refused: BadPolicy) {
                assertNotNull(refused.message)
            }
        }
        fun JSONObject.rule(index: Int) = getJSONArray("rules").getJSONObject(index)
        fun JSONObject.closure(index: Int) = getJSONArray("closures").getJSONObject(index)
        broken("a closure over before it begins") { closure(0).put("until", 1_760_000_300_000) }
        broken("a closure nobody closed") { closure(0).remove("by") }
        broken("a closure and a rule with one id") { closure(0).put("id", "no-shop") }
        broken("a link that is not https") { closure(0).getJSONObject("instead").put("url", "intent://scan") }
        broken("an offer of nothing") { closure(1).getJSONObject("instead").remove("app") }
        broken("no revision") { remove("revision") }
        broken("a revision that is text") { put("revision", "8") }
        broken("a managed that is text") { put("managed", "false") }
        broken("no rules") { remove("rules") }
        broken("a rule that is no object") { getJSONArray("rules").put("block") }
        broken("no exceptions") { remove("exceptions") }
        broken("no report") { remove("report") }
        broken("two rules with one id") { rule(1).put("id", "no-shop") }
        broken("an id with a space") { rule(0).put("id", "no shop") }
        broken("no apps") { rule(0).remove("apps") }
        broken("only and except at once") { rule(0).getJSONObject("apps").put("except", JSONArray()) }
        broken("only nothing") { rule(0).put("apps", Sent.apps()) }
        broken("a package that is a number") { rule(0).put("apps", JSONObject().put("only", JSONArray(listOf(7)))) }
        broken("half past twenty-five") { rule(1).put("from", "25:30") }
        broken("half past nine without its zero") { rule(1).put("from", "9:30") }
        broken("an eighth day") { rule(1).put("days", JSONArray(listOf(7))) }
        broken("no days at all") { rule(1).put("days", JSONArray()) }
        broken("a limit of nothing") { rule(2).put("minutes", 0) }
        broken("a limit longer than a day") { rule(2).put("minutes", 1441) }
        broken("half a minute") { rule(2).put("minutes", 0.5) }
        broken("a streak with no minutes") { rule(3).remove("minutes") }
        broken("an exception with no end") { getJSONArray("exceptions").getJSONObject(0).remove("until") }
        broken("a phrase of one letter") { getJSONObject("report").getJSONObject("notices").put("phrases", JSONArray(listOf("a"))) }
        broken("managed with no way out") { remove("recovery") }
        broken("a recovery hash cut short") { getJSONObject("recovery").put("hash", "c2FsdA==") }
        broken("a recovery that is quick to guess") { getJSONObject("recovery").put("iterations", 1000) }
    }
}
