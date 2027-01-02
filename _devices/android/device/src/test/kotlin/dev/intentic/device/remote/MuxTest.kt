package dev.intentic.device.remote

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class MuxTest {
    private fun netd(serve: (MuxStream) -> Unit) = FakeNetd { stream -> thread(isDaemon = true) { serve(stream) } }

    @Test
    fun `a stream netd opens is taken, carries bytes both ways and ends from either side`() {
        val netd = netd { stream ->
            val said = ByteArray(5)
            var at = 0
            while (at < said.size) at += stream.input.read(said, at, said.size - at)
            stream.output.write(said.reversedArray())
            stream.close()
        }
        val far = netd.open()
        assertEquals(Mux.ACK, netd.frames.poll(5, TimeUnit.SECONDS)!!.flags)
        far.say("he".toByteArray())
        far.say("llo".toByteArray())
        assertEquals("olleh", String(far.take(5)))
        assertTrue(far.ended())
    }

    @Test
    fun `a frame cut across messages, and several in one, read as they were sent`() {
        val heard = CountDownLatch(1)
        var text = ""
        val netd = netd { stream ->
            text = String(stream.input.readBytes())
            heard.countDown()
        }
        val far = netd.open()
        val whole = Mux.header(Mux.DATA, 0, far.id, 3) + "abc".toByteArray() + Mux.header(Mux.DATA, 0, far.id, 3) + "def".toByteArray() + Mux.header(Mux.DATA, Mux.FIN, far.id, 0)
        listOf(0 until 5, 5 until 13, 13 until 28, 28 until whole.size).forEach { netd.mux.receive(whole.sliceArray(it)) }
        assertTrue(heard.await(5, TimeUnit.SECONDS))
        assertEquals("abcdef", text)
    }

    @Test
    fun `a ping is answered with its own number`() {
        val netd = netd {}
        netd.mux.receive(Mux.header(Mux.PING, Mux.SYN, 0, 77))
        val pong = netd.frames.poll(5, TimeUnit.SECONDS)!!
        assertEquals(listOf(Mux.PING, Mux.ACK, 77), listOf(pong.type, pong.flags, pong.length))
    }

    @Test
    fun `what is written waits for the window netd grants`() {
        val done = CountDownLatch(1)
        val netd = netd { stream ->
            stream.output.write(ByteArray(Mux.WINDOW + 10) { 7 })
            done.countDown()
        }
        val far = netd.open()
        far.grants = false
        far.take(Mux.WINDOW)
        assertFalse("it waits at the end of the window", done.await(200, TimeUnit.MILLISECONDS))
        netd.mux.receive(Mux.header(Mux.WINDOW_UPDATE, 0, far.id, 10))
        assertArrayEquals(ByteArray(10) { 7 }, far.take(10))
        assertTrue(done.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun `netd is granted more as the phone reads, and one that sends past its window loses the stream`() {
        val go = CountDownLatch(1)
        val netd = netd { stream ->
            go.await()
            val into = ByteArray(64 * 1024)
            while (stream.input.read(into) >= 0) Unit
        }
        val far = netd.open()
        netd.frames.poll(5, TimeUnit.SECONDS)
        repeat(4) { far.say(ByteArray(64 * 1024)) }
        far.say(ByteArray(1))
        assertEquals("one byte past the window", Mux.RST, netd.frames.poll(5, TimeUnit.SECONDS)!!.flags)
        val next = netd.open()
        go.countDown()
        netd.frames.poll(5, TimeUnit.SECONDS)
        repeat(3) { next.say(ByteArray(64 * 1024)) }
        val grant = netd.frames.poll(5, TimeUnit.SECONDS)!!
        assertEquals(Mux.WINDOW_UPDATE, grant.type)
        assertTrue(grant.length >= Mux.WINDOW / 2)
    }

    @Test
    fun `losing the uplink ends every stream, and a writer that was waiting`() {
        val ended = CountDownLatch(2)
        val netd = netd { stream ->
            if (stream.input.read() < 0) ended.countDown()
        }
        netd.open()
        val writing = netd { stream ->
            try {
                stream.output.write(ByteArray(Mux.WINDOW + 1))
            } catch (gone: IOException) {
                ended.countDown()
            }
        }
        writing.open().grants = false
        Thread.sleep(100)
        netd.mux.close()
        writing.mux.close()
        assertTrue(ended.await(5, TimeUnit.SECONDS))
    }

    @Test(expected = IOException::class)
    fun `bytes that are no yamux frame end the session`() {
        netd {}.mux.receive("GET / HTTP/1.1\r\n".toByteArray())
    }

    @Test
    fun `a large frame cut into tiny pieces and a multi-part write both arrive intact`() {
        val payload = ByteArray(100 * 1024) { (it * 31 + 7).toByte() }
        val heard = CountDownLatch(1)
        var got = ByteArray(0)
        val netd = netd { stream ->
            val ws = ServerWebSocket(stream.input, stream.output)
            ws.binary(MediaWire.video(true, 42, 99), payload)
            got = stream.input.readBytes()
            heard.countDown()
        }
        val far = netd.open()
        val (op, body) = far.message()
        assertEquals(FarStream.BINARY, op)
        assertArrayEquals(MediaWire.video(true, 42, 99) + payload, body)
        val incoming = Mux.header(Mux.DATA, 0, far.id, payload.size) + payload + Mux.header(Mux.DATA, Mux.FIN, far.id, 0)
        for (start in 0 until incoming.size step 373) {
            netd.mux.receive(incoming.copyOfRange(start, minOf(start + 373, incoming.size)))
        }
        assertTrue(heard.await(5, TimeUnit.SECONDS))
        assertArrayEquals(payload, got)
    }
}
