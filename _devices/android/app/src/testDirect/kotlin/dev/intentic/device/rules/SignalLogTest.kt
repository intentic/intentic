package dev.intentic.device.rules

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SignalLogTest {
    private val file = File.createTempFile("signals", ".jsonl").also { it.delete() }
    private var epochs = 0

    private fun log() = SignalLog(file) { "e-${++epochs}" }

    private fun SignalLog.met(count: Int = 1) = repeat(count) { add(Signal(SignalKind.RULE_MET, 1_000L + it, rule = "r")) }

    private fun SignalLog.ask(epoch: String?, after: Long): JSONObject = answer(JSONObject().put("after", after).apply { epoch?.let { put("epoch", it) } })

    private fun seqs(batch: JSONObject): List<Long> = batch.getJSONArray("signals").let { array -> (0 until array.length()).map { array.getJSONObject(it).getLong("seq") } }

    @Test
    fun `signals are numbered from 1, and what the sandbox kept is never offered again`() {
        val log = log()
        log.met(3)
        val first = log.ask(null, 0)
        assertEquals("e-1", first.getString("epoch"))
        assertEquals(listOf(1L, 2L, 3L), seqs(first))
        assertFalse(first.getBoolean("more"))
        assertEquals("asked again without keeping any, the same again", listOf(1L, 2L, 3L), seqs(log.ask("e-1", 0)))
        assertEquals(listOf(3L), seqs(log.ask("e-1", 2)))
        assertEquals("the ones it said it kept are gone for good", listOf(3L), seqs(log.ask("e-1", 0)))
        assertEquals(emptyList<Long>(), seqs(log.ask("e-1", 3)))
        assertEquals(0, log.waiting())
        assertEquals("and stay for the phone's own user, as sent", listOf(true, true, true), log.shown(10).map { it.sent })
    }

    @Test
    fun `an epoch the phone does not know is answered from the first still waiting`() {
        val log = log()
        log.met(5)
        log.ask("e-1", 2)
        assertEquals(listOf(3L, 4L, 5L), seqs(log.ask("another", 400)))
    }

    @Test
    fun `more than a batch says there is more`() {
        val log = log()
        log.met(SignalLog.BATCH + 1)
        val batch = log.ask(null, 0)
        assertEquals(SignalLog.BATCH, seqs(batch).size)
        assertTrue(batch.getBoolean("more"))
        val rest = log.ask("e-1", SignalLog.BATCH.toLong())
        assertEquals(listOf(SignalLog.BATCH + 1L), seqs(rest))
        assertFalse(rest.getBoolean("more"))
    }

    @Test
    fun `the log, its epoch and its count outlive a restart`() {
        log().met(4)
        log().ask("e-1", 4)
        val again = log()
        assertEquals("e-1", again.epoch)
        again.met()
        assertEquals("numbers go on even when nothing waits", listOf(5L), seqs(again.ask("e-1", 4)))
    }

    @Test
    fun `a line cut short by a lost battery is left out, and the rest is kept`() {
        log().met(3)
        file.appendText("""{"seq":4,"at":5,"ki""")
        val again = log()
        assertEquals(listOf(1L, 2L, 3L), seqs(again.ask("e-1", 0)))
        again.met()
        assertEquals("the next one starts a line of its own", 4, log().waiting())
    }

    @Test
    fun `a file that lost its end starts a new epoch rather than use a number twice`() {
        val log = log()
        log.met(2)
        val batch = log.ask("e-1", 9)
        assertNotEquals("e-1", batch.getString("epoch"))
        assertEquals(listOf(1L, 2L), seqs(batch))
    }

    @Test
    fun `a sandbox that never asks costs the oldest, not the newest`() {
        val log = log()
        log.met(SignalLog.MAX_WAITING + 10)
        assertEquals(SignalLog.MAX_WAITING, log.waiting())
        assertEquals(11L, seqs(log.ask(null, 0)).first())
    }

    @Test
    fun `every text fits what the contract carries, and no emoji is cut in half`() {
        val log = log()
        log.add(Signal(SignalKind.NOTICE_MATCHED, 1, title = "t".repeat(500), text = "x".repeat(499) + "\uD83D\uDE00", phrase = "p".repeat(200), what = "w".repeat(99)))
        val signal = log.shown(1).single().json
        assertEquals(200, signal.getString("title").length)
        assertEquals("x".repeat(499), signal.getString("text"))
        assertEquals(100, signal.getString("phrase").length)
        assertEquals(60, signal.getString("what").length)
        assertFalse("what is not said is not there", signal.has("package"))
    }
}
