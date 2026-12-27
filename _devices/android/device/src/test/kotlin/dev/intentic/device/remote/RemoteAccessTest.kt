package dev.intentic.device.remote

import dev.intentic.device.FakeScheduler
import dev.intentic.device.protocol.RpcError
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Executors

class RemoteAccessTest {
    private class Dialled(val url: String, val headers: Map<String, String>, val listener: UplinkListener) : UplinkSocket {
        var closed = false
        override fun send(message: ByteArray): Boolean = !closed
        override fun close() {
            closed = true
        }
    }

    private val scheduler = FakeScheduler()
    private val dialled = mutableListOf<Dialled>()
    private var answers = true
    private var refusal: String? = null
    private var pulses = 0
    private val threads = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }
    private val mirror = Mirror(FakeLiveScreen(), FakeHands(), { Allowed(true, true) }, { Extent(1, 1) }, { JSONObject() }, threads)
    private val access = RemoteAccess(
        mirror,
        { url, headers, listener -> Dialled(url, headers, listener).also { dialled += it; if (answers) listener.onOpen(it) } },
        scheduler, threads, { "https://box.example/" }, { refusal }, { JSONObject().put("version", "1") }, { pulses += 1 },
    )

    private fun ask(token: String = "t1"): JSONObject = JSONObject().put("device", "pixel-8").put("uplinkToken", token).put("mediaKey", KEY)

    @Test
    fun `asked for, it dials the sandbox as this device and answers once it is up`() {
        assertEquals("1", access.start(ask()).getString("version"))
        val uplink = dialled.single()
        assertEquals("wss://box.example/system/device-uplink", uplink.url)
        assertEquals(mapOf("authorization" to "Bearer t1", "x-intentic-device" to "pixel-8"), uplink.headers)
        access.start(ask())
        assertEquals("the same uplink serves the next viewer", 1, dialled.size)
        access.start(ask("t2"))
        assertTrue("another token replaces it", uplink.closed)
        assertEquals(2, dialled.size)
    }

    @Test
    fun `it rests a minute after the last viewer, and never while somebody watches`() {
        access.start(ask())
        access.watching(1)
        scheduler.advance(10 * 60_000)
        assertEquals("said once a minute while watched", 11, pulses)
        assertTrue(!dialled.single().closed)
        access.watching(0)
        scheduler.advance(59_000)
        assertTrue(!dialled.single().closed)
        scheduler.advance(1_000)
        assertTrue(dialled.single().closed)
        assertEquals(11, pulses)
        scheduler.advance(10 * 60_000)
        assertEquals("and stays down until it is asked for", 1, dialled.size)
        access.start(ask())
        assertEquals(2, dialled.size)
    }

    @Test
    fun `an uplink that breaks is dialled again while somebody was just watching, then left`() {
        access.start(ask())
        access.watching(1)
        answers = false
        dialled.last().listener.onEnded(null)
        access.watching(0)
        scheduler.advance(1_000)
        assertEquals(2, dialled.size)
        dialled.last().listener.onEnded(503)
        scheduler.advance(2_000)
        assertEquals("the ladder climbs", 3, dialled.size)
        dialled.last().listener.onEnded(null)
        scheduler.advance(60_000)
        assertTrue("what was still being dialled is given up", dialled.size == 3 || dialled.last().closed)
        val before = dialled.size
        scheduler.advance(10 * 60_000)
        assertEquals(before, dialled.size)
    }

    @Test
    fun `withdrawn or refused by the sandbox, it waits to be started again`() {
        for (code in listOf(4003, 401, 403)) {
            access.start(ask("t$code"))
            val before = dialled.size
            dialled.last().listener.onEnded(code)
            scheduler.advance(10 * 60_000)
            assertEquals("$code", before, dialled.size)
        }
    }

    @Test
    fun `a sandbox that refuses the dial is why the start failed`() {
        answers = false
        val asked = threads.submit<RpcError> { assertThrows(RpcError::class.java) { access.start(ask()) } }
        eventually("dialled") { dialled.isNotEmpty() }
        dialled.last().listener.onEnded(403)
        assertTrue(asked.get().message!!.contains("403"))
    }

    @Test
    fun `nobody may look while the phone says why not, and what was up ends`() {
        refusal = "Refused: off."
        assertEquals("Refused: off.", assertThrows(RpcError::class.java) { access.start(ask()) }.message)
        refusal = null
        access.start(ask())
        refusal = "Refused: off."
        access.allowedChanged()
        assertTrue(dialled.single().closed)
    }

    @Test
    fun `Stop on the phone ends it and holds the next one off for a minute`() {
        access.start(ask())
        access.end(holdOff = true)
        assertTrue(dialled.single().closed)
        assertTrue(assertThrows(RpcError::class.java) { access.start(ask()) }.message!!.contains("just stopped"))
        scheduler.advance(60_000)
        access.start(ask())
        assertEquals(2, dialled.size)
    }
}
