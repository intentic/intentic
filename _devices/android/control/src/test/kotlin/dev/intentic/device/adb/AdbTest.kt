package dev.intentic.device.adb

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/** The phone's own way into its debugging daemon, against one made up for the test. Pairing with a real one was run on Android 12. */
class AdbTest {
    private val asked = ArrayList<String>()
    private var received = ByteArray(0)
    private val daemon = FakeDaemon(ME) { service, body ->
        asked += service
        received = body
        when {
            service.startsWith("shell") -> packet(1, "one\n") + packet(2, "oops\n") + packet(1, "x".repeat(LONG)) + packet(3, "\u0007")
            else -> "Success\n".toByteArray()
        }
    }

    @After
    fun close() = daemon.close()

    @Test
    fun `the code on the screen pairs the app, and the daemon is left with its key and its name`() {
        assertEquals(FakeDaemon.GUID, AdbPairing.pair(daemon.pairingPort, "123456", ME, "Intentic"))
        assertEquals(adbPublicKey(ME.publicKey, "Intentic"), daemon.paired)
    }

    @Test
    fun `another code does not, and says it was the code`() {
        assertThrows(WrongPairingCode::class.java) { AdbPairing.pair(daemon.pairingPort, "123457", ME, "Intentic") }
        assertEquals(null, daemon.paired)
        // The daemon goes on taking the right one.
        AdbPairing.pair(daemon.pairingPort, "123456", ME, "Intentic")
    }

    @Test
    fun `a command answers with both its streams and its exit code, however many pieces it comes in`() {
        AdbConnection.open(daemon.port, ME).use { phone ->
            val said = phone.shell("do it")
            assertEquals(7, said.exitCode)
            assertEquals("oops\n", said.stderr)
            assertEquals("one\n" + "x".repeat(LONG), said.stdout)
            assertEquals("a second one goes over the same connection", 7, phone.shell("again").exitCode)
        }
        assertEquals(listOf("shell,v2,raw:do it", "shell,v2,raw:again"), asked)
    }

    @Test
    fun `a file arrives whole`() {
        val apk = ByteArray(300_001).also { SecureRandom().nextBytes(it) }
        val said = AdbConnection.open(daemon.port, ME).use { it.send("exec:cmd package install -S ${apk.size}", apk.inputStream(), apk.size.toLong(), 10_000) }
        assertEquals("Success\n", said)
        assertArrayEquals(apk, received)
    }

    @Test
    fun `a key the daemon does not know is told apart from everything else that can go wrong`() {
        assertThrows(AdbNotPaired::class.java) { AdbConnection.open(daemon.port, SoftIdentity()).use { it.shell("id") } }
        val refused = assertThrows(IOException::class.java) { AdbConnection.open(daemon.port, ME).use { it.send("refused:", ByteArray(0).inputStream(), 0, 1000) } }
        assertFalse(refused is AdbNotPaired)
        assertTrue(refused.message!!.contains("refused"))
    }

    @Test
    fun `the exchange is BoringSSL's, bit for bit`() {
        // Taken from this code after it paired with Android 12's own daemon, so a change that would not pair any more shows.
        val client = Spake2(Spake2.Role.CLIENT, "123456".toByteArray(), counting(1))
        val server = Spake2(Spake2.Role.SERVER, "123456".toByteArray(), counting(2))
        assertArrayEquals(client.key(server.message), server.key(client.message))
        assertEquals(EXCHANGED, MessageDigest.getInstance("SHA-256").digest(client.message + server.message + client.key(server.message)).toHex())
        assertFalse(client.key(server.message).contentEquals(Spake2(Spake2.Role.SERVER, "123457".toByteArray(), counting(2)).key(client.message)))
        assertThrows("no point has this y", IllegalArgumentException::class.java) { client.key(ByteArray(32).also { it[0] = 2 }) }
    }

    @Test
    fun `the public key is Android's own struct of it`() {
        val (struct, name) = adbPublicKey(ME.publicKey, "Intentic").split(" ")
        assertEquals("Intentic", name)
        val read = ByteBuffer.wrap(Base64.getDecoder().decode(struct)).order(ByteOrder.LITTLE_ENDIAN)
        val n = ME.publicKey.modulus
        val word = BigInteger.ONE.shiftLeft(32)
        assertEquals(64, read.getInt())
        val inverse = BigInteger.valueOf(read.getInt().toLong() and 0xffffffffL)
        assertEquals("n times it is -1", word - BigInteger.ONE, (n * inverse).mod(word))
        assertEquals(n, BigInteger(1, ByteArray(256).also(read::get).reversedArray()))
        assertEquals(BigInteger.valueOf(2).modPow(BigInteger.valueOf(4096), n), BigInteger(1, ByteArray(256).also(read::get).reversedArray()))
        assertEquals(ME.publicKey.publicExponent.toInt(), read.getInt())
        assertFalse(read.hasRemaining())
    }

    @Test
    fun `whatever is in a word, the shell reads it as one`() {
        assertEquals("""'a b'\''; rm -rf $(x)'""", AdbConnection.quoted("a b'; rm -rf $(x)"))
    }

    private fun packet(stream: Int, text: String): ByteArray =
        text.toByteArray().let { ByteBuffer.allocate(5 + it.size).order(ByteOrder.LITTLE_ENDIAN).put(stream.toByte()).putInt(it.size).put(it).array() }

    private fun counting(from: Int): SecureRandom = object : SecureRandom() {
        override fun nextBytes(bytes: ByteArray) = bytes.indices.forEach { bytes[it] = (from + it).toByte() }
    }

    private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }

    private companion object {
        val ME = SoftIdentity()
        const val LONG = 10_000
        const val EXCHANGED = "4b7215c6f81ef0c314ebf77031ea3dd2ae711fd4961c433a9b9161491e3f2d32"
    }
}
