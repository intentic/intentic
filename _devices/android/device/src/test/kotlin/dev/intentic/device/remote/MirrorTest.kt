package dev.intentic.device.remote

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread

const val KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY"

/** A token as the sandbox's daemon mints one. */
fun mint(readOnly: Boolean = false, iat: Long = 1_000, exp: Long = iat + 120_000, subject: String = "media/screen-0"): String {
    val payload = JSONObject().put("s", subject).put("exp", exp).put("ro", readOnly).put("iat", iat).toString().toByteArray()
    val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(Base64.getUrlDecoder().decode(KEY), "HmacSHA256")) }
    val encoder = Base64.getUrlEncoder().withoutPadding()
    return "${encoder.encodeToString(payload)}.${encoder.encodeToString(mac.doFinal(payload))}"
}

class FakeLiveScreen : LiveScreen {
    var audience: Audience? = null
    var keyframes = 0
    var slowed = 0
    var box: Box? = null
    var free = false
    override fun start(to: Audience) {
        audience = to
    }
    override fun stop() {
        audience = null
    }
    override fun fit(box: Box) {
        this.box = box
    }
    override fun withoutH264(asked: Boolean) {
        free = asked
    }
    override fun keyframe() {
        keyframes += 1
    }
    override fun slower() {
        slowed += 1
    }
    override fun rate(): Int = 2_000_000
}

class FakeHands(var on: Boolean = true) : RemoteHands {
    val did = CopyOnWriteArrayList<String>()
    override fun ready(): Boolean = on
    override fun finger(press: Press, x: Int, y: Int) {
        did += "$press $x,$y"
    }
    override fun scroll(x: Int, y: Int, dx: Double, dy: Double) {
        did += "scroll $x,$y by $dx,$dy"
    }
    override fun key(press: KeyPress, copied: (String) -> Unit) {
        did += "key ${if (press.ctrl) "Ctrl+" else ""}${if (press.shift) "Shift+" else ""}${press.key}"
        if (press == KeyPress("c", ctrl = true)) copied("from the phone")
    }
    override fun text(text: String) {
        did += "text $text"
    }
    override fun clipboard(text: String) {
        did += "clipboard $text"
    }
    override fun release() {
        did += "release"
    }
    @Volatile
    var attended = false
    override fun attended(here: Boolean) {
        attended = here
    }
}

/** Waits for what another thread is about to do. */
fun eventually(what: String, holds: () -> Boolean) {
    val until = System.nanoTime() + 5_000_000_000
    while (!holds()) {
        assertTrue(what, System.nanoTime() < until)
        Thread.sleep(5)
    }
}

class MediaTokenTest {
    private val golden = JSONObject(File(System.getProperty("intentic.golden.phoneWire")!!).readText()).getJSONObject("screen")

    @Test
    fun `the token the sandbox mints opens the screen it names, until it runs out`() {
        val tokens = MediaTokens(golden.getString("mediaKey"))
        val exp = golden.getLong("exp")
        val claims = tokens.check(golden.getString("token"), golden.getString("s"), exp - 1)
        assertEquals(Claims(golden.getString("s"), exp, golden.getBoolean("ro"), golden.getLong("iat")), claims)
        assertEquals("the one screen a phone has is the one the sandbox names", golden.getString("s"), Mirror.SUBJECT)
        assertThrows(TokenRefused::class.java) { tokens.check(golden.getString("token"), golden.getString("s"), exp) }
    }

    @Test
    fun `any other token opens nothing`() {
        val tokens = MediaTokens(KEY)
        val good = mint()
        for (bad in listOf("", "x", ".", "$good.", good.dropLast(2), "A$good", mint(subject = "media/screen-1"), mint(subject = "terminal/0"))) {
            assertThrows(TokenRefused::class.java) { tokens.check(bad, Mirror.SUBJECT, 1_000) }
        }
        assertThrows(TokenRefused::class.java) { MediaTokens("b3RoZXIta2V5").check(good, Mirror.SUBJECT, 1_000) }
    }
}

class MirrorTest {
    private val screen = FakeLiveScreen()
    private val hands = FakeHands()
    private var allowed = Allowed(view = true, control = true)
    @Volatile
    private var clock = 1_000L
    private val counts = CopyOnWriteArrayList<Int>()
    private val mirror = Mirror(
        screen, hands, { allowed }, { Extent(1080, 2400) }, { JSONObject().put("version", "1.2.3") },
        Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }, { clock }, { counts += it },
    ).also { it.open(KEY) }
    private val netd = FakeNetd { stream ->
        thread(isDaemon = true) {
            try {
                mirror.serve(stream.input, stream.output)
            } catch (ignored: IOException) {
                // As RemoteAccess has it.
            }
            stream.close()
        }
    }
    private val shape = Shape(540, 1200, 1.0, "avc1.42c01f")

    private fun viewer(token: String = mint()): FarStream = netd.open().also { assertEquals(101, it.watch(token)) }

    private fun FarStream.json(): JSONObject {
        while (true) {
            val (op, body) = message()
            assertEquals(FarStream.TEXT, op)
            val said = JSONObject(String(body))
            if (said.getString("type") != "stats") return said
        }
    }

    private fun FarStream.picture(): Pair<ByteBuffer, String> {
        while (true) {
            val (op, body) = message()
            if (op == FarStream.BINARY) return ByteBuffer.wrap(body) to String(body.copyOfRange(MediaWire.HEADER, body.size))
        }
    }

    @Test
    fun `the daemon's own questions are answered on one connection after another`() {
        val far = netd.open()
        assertEquals(200 to "1.2.3", far.ask("GET /health HTTP/1.1\nhost: x\n\n").let { (status, body) -> status to JSONObject(body).getString("version") })
        assertEquals(200, far.ask("GET /info HTTP/1.1\nhost: x\n\n").first)
        assertEquals(200 to 0, far.ask("POST /viewers/drop?read_write=1 HTTP/1.1\nhost: x\ncontent-length: 2\n\n{}").let { (status, body) -> status to JSONObject(body).getInt("dropped") })
        assertEquals(404, far.ask("GET /terminals HTTP/1.1\nhost: x\n\n").first)
    }

    @Test
    fun `everybody is sent VP9 while one of them plays no H264`() {
        viewer()
        eventually("the screen starts") { screen.audience != null }
        assertFalse(screen.free)
        val other = viewer("${mint()}&av1=1&h264=0")
        eventually("the codec changes for the one that plays no other") { screen.free }
        other.hangUp()
        eventually("it changes back once that one left") { !screen.free }
    }

    @Test
    fun `a viewer hears what the pictures are, then gets them from a keyframe on`() {
        val far = viewer()
        eventually("the screen starts with its first viewer") { screen.audience != null }
        mirror.shape(shape)
        val hello = far.json()
        assertEquals(listOf("hello", 540, 1200, "avc1.42c01f", false), listOf("type", "width", "height", "codec", "readOnly").map { hello.get(it) })
        mirror.picture(Picture("delta".toByteArray(), key = false))
        clock += 40
        mirror.picture(Picture("first".toByteArray(), key = true))
        mirror.picture(Picture("second".toByteArray(), key = false))
        val (head, bytes) = far.picture()
        assertEquals("first", bytes)
        assertEquals("video, key, id 1, 40 ms after hello, whole", listOf(1, 1, 1, 40, 0, 1), listOf(head.get(0).toInt(), head.get(1).toInt(), head.getInt(2), head.getInt(6), head.get(12).toInt(), head.get(13).toInt()))
        assertEquals("second", far.picture().second)
    }

    @Test
    fun `pointer, wheel and keys land on the phone in its own pixels`() {
        val far = viewer()
        mirror.shape(shape)
        far.json()
        far.text("""{"type":"mouse","action":"down","x":100,"y":200,"button":0,"buttons":1,"clickCount":1}""")
        far.text("""{"type":"mouse","action":"move","x":110,"y":210,"buttons":1}""")
        far.text("""{"type":"mouse","action":"up","x":110,"y":210,"button":0,"buttons":0,"clickCount":1}""")
        far.text("""{"type":"mouse","action":"move","x":1,"y":1,"buttons":0}""")
        far.text("""{"type":"mouse","action":"down","x":1,"y":1,"button":2,"buttons":2}""")
        far.text("""{"type":"scroll","x":10,"y":20,"dx":0,"dy":50}""")
        far.text("""{"type":"key","key":"Control","code":"ControlLeft","action":"down"}""")
        far.text("""{"type":"key","key":"a","code":"KeyA","action":"down"}""")
        far.text("""{"type":"key","key":"a","code":"KeyA","action":"up"}""")
        far.text("""{"type":"key","key":"Control","code":"ControlLeft","action":"up"}""")
        far.text("""{"type":"key","key":"A","action":"press","shift":true}""")
        far.text("""{"type":"clipboard","content":{"text":"copied"}}""")
        far.text("not json")
        far.text("""{"type":"text","text":"zażółć"}""")
        val want = listOf("DOWN 200,400", "MOVE 220,420", "UP 220,420", "key GoBack", "scroll 20,40 by 0.0,100.0", "key Ctrl+a", "key Shift+A", "clipboard copied", "text zażółć")
        eventually("${hands.did}") { hands.did.size >= want.size }
        assertEquals(want, hands.did.toList())
        far.hangUp()
        eventually("a viewer that leaves lets go") { hands.did.last() == "release" }
    }

    @Test
    fun `what a copy put on the phone's clipboard goes back to whoever pressed it`() {
        val far = viewer()
        mirror.shape(shape)
        far.json()
        far.text("""{"type":"key","key":"c","action":"press","ctrl":true}""")
        val said = far.json()
        assertEquals("clipboard" to "from the phone", said.getString("type") to said.getJSONObject("content").getString("text"))
    }

    @Test
    fun `a viewer that may only watch, or a phone nobody may touch, takes no input`() {
        val watcher = viewer(mint(readOnly = true))
        mirror.shape(shape)
        assertTrue(watcher.json().getBoolean("readOnly"))
        watcher.text("""{"type":"key","key":"GoHome"}""")
        val driver = viewer()
        assertFalse(driver.json().getBoolean("readOnly"))
        assertTrue("somebody who may touch is here", hands.attended)
        allowed = Allowed(view = true, control = false)
        mirror.allowedChanged()
        assertFalse(hands.attended)
        assertTrue("it hears that its input stopped counting", driver.json().getBoolean("readOnly"))
        driver.text("""{"type":"key","key":"GoHome"}""")
        driver.text("""{"type":"ping","t":5}""")
        watcher.text("""{"type":"ping","t":6}""")
        assertEquals(5.0, driver.json().getDouble("t"), 0.0)
        assertEquals("nothing changed for the one who only watches", 6.0, watcher.json().getDouble("t"), 0.0)
        assertEquals(emptyList<String>(), hands.did.toList())
    }

    @Test
    fun `a phone with no picture says why, to who is there and to who comes`() {
        val far = viewer()
        eventually("started") { screen.audience != null }
        mirror.standby(Standby.SCREEN_OFF)
        assertEquals("screen-off", far.json().getString("cause"))
        assertEquals("screen-off", viewer().json().getString("cause"))
        far.text("""{"type":"key","key":"WakeUp"}""")
        eventually("the screen can be turned on while there is no picture") { hands.did.contains("key WakeUp") }
    }

    @Test
    fun `dropping the viewers closes them, and only a token minted after opens the screen again`() {
        val watcher = viewer(mint(readOnly = true))
        val driver = viewer()
        clock = 2_000
        assertEquals(1, mirror.drop(driversOnly = true))
        assertEquals(MediaWire.CLOSE_DROPPED, driver.message().let { (op, body) -> assertEquals(FarStream.CLOSE, op); ByteBuffer.wrap(body).short.toInt() })
        assertEquals(403, netd.open().watch(mint(iat = 1_999)))
        viewer(mint(readOnly = true, iat = 1_999))
        viewer(mint(iat = 2_000))
        assertEquals(3, mirror.drop(driversOnly = false))
        assertEquals(FarStream.CLOSE, watcher.message().first)
        assertEquals(403, netd.open().watch(mint(readOnly = true, iat = 1_999)))
        eventually("nobody watches, so nothing is drawn: $counts") { counts.last() == 0 && screen.audience == null }
    }

    @Test
    fun `a request that is no viewer's is refused`() {
        assertEquals(403, netd.open().watch("nonsense"))
        assertEquals(403, netd.open().watch(mint(), session = "screen-1"))
        assertEquals(401, netd.open().ask("GET /media/screen-0 HTTP/1.1\nconnection: Upgrade\nupgrade: websocket\nsec-websocket-version: 13\nsec-websocket-key: eA==\n\n").first)
        assertEquals(400, netd.open().ask("GET /media/screen-0?token=${mint()} HTTP/1.1\nhost: x\n\n").first)
        allowed = Allowed(view = false, control = false)
        assertEquals(404, netd.open().watch(mint()))
    }

    @Test
    fun `the picture is as large as the largest view, and stops while nobody has it in sight`() {
        val small = viewer()
        small.text("""{"type":"resize","width":200,"height":400,"scale":2}""")
        eventually("the first box") { screen.box?.width == 400 }
        val large = viewer()
        large.text("""{"type":"resize","width":600,"height":900,"scale":1}""")
        eventually("the larger one") { screen.box?.width == 600 }
        large.hangUp()
        eventually("and the first again") { screen.box?.width == 400 }
        small.text("""{"type":"pause"}""")
        eventually("out of sight") { screen.audience == null }
        small.text("""{"type":"resume"}""")
        eventually("back in sight") { screen.audience != null }
    }

    @Test
    fun `a viewer that falls behind is spared the pictures until it catches up, then gets a keyframe`() {
        val far = viewer()
        mirror.shape(shape)
        far.json()
        mirror.picture(Picture("k1".toByteArray(), key = true))
        repeat(3) { mirror.picture(Picture("d$it".toByteArray(), key = false)) }
        assertEquals(listOf("k1", "d0", "d1", "d2"), (1..4).map { far.picture().second })
        clock += 500
        mirror.picture(Picture("late".toByteArray(), key = false))
        assertEquals(1, screen.slowed)
        mirror.picture(Picture("later".toByteArray(), key = false))
        assertEquals("said once", 1, screen.slowed)
        val asked = screen.keyframes
        far.text("""{"type":"ack","id":4,"decodeMs":3}""")
        eventually("the link drained") { screen.keyframes == asked + 1 }
        mirror.picture(Picture("skipped".toByteArray(), key = false))
        mirror.picture(Picture("k2".toByteArray(), key = true))
        assertEquals("k2", far.picture().second)
    }

    @Test
    fun `a viewer whose pictures were all left out before they went still gets its next keyframe`() {
        val sent = ByteArrayOutputStream()
        val keyframes = AtomicInteger()
        val viewer = Viewer(ServerWebSocket(ByteArrayInputStream(ByteArray(0)), sent), Claims(Mirror.SUBJECT, 121_000, false, 1_000), true, { clock }, { keyframes.incrementAndGet() }, {})
        viewer.hello("hello")
        viewer.show(Picture("k1".toByteArray(), key = true))
        repeat(3) { viewer.show(Picture("d$it".toByteArray(), key = false)) }
        clock += 500
        viewer.show(Picture("late".toByteArray(), key = false))
        val writer = thread(isDaemon = true) { viewer.write { 0 } }
        eventually("only the hello went") { sent.size() > 0 }
        clock += 1_000
        eventually("a keyframe is asked for by itself") { keyframes.get() > 0 }
        viewer.show(Picture("k2".toByteArray(), key = true))
        viewer.leave(MediaWire.CLOSE_DROPPED, "")
        writer.join(5_000)
        assertFalse(writer.isAlive)
        assertFalse("nothing left out was sent", String(sent.toByteArray(), Charsets.ISO_8859_1).contains("k1"))
    }

    @Test
    fun `a socket whose newest token ran out is closed, and a fresh token keeps it`() {
        val kept = viewer()
        val left = viewer()
        kept.text("""{"type":"token","token":"${mint(iat = 1_500, exp = 900_000)}"}""")
        // Both answered, so both watch the clock from before it moves.
        for (viewer in listOf(kept, left)) {
            viewer.text("""{"type":"ping","t":1}""")
            assertEquals("pong", viewer.json().getString("type"))
        }
        clock = 121_000 + MediaWire.TOKEN_GRACE_MS + 1
        assertEquals(MediaWire.CLOSE_EXPIRED, left.message().let { (op, body) -> assertEquals(FarStream.CLOSE, op); ByteBuffer.wrap(body).short.toInt() })
        kept.text("""{"type":"ping","t":2}""")
        assertEquals("pong", kept.json().getString("type"))
    }
}
