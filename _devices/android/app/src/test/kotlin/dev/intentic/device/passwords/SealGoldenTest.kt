package dev.intentic.device.passwords

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Reads `_shared/sandbox-contract/golden/keyring-seal.json`, the same vectors as `keyring-seal.test.ts`, and
 * `golden/crypto-suites.json`, the hkem/1 vectors every port of the suite reproduces.
 */
class SealGoldenTest {
    private val golden = JSONObject(File(requireNotNull(System.getProperty("intentic.golden.keyringSeal")) { "gradle passes the golden path" }).readText())
    private val suites = JSONObject(File(requireNotNull(System.getProperty("intentic.golden.cryptoSuites")) { "gradle passes the golden path" }).readText())

    @Test
    fun `capture vector matches TypeScript`() {
        val vector = golden.getJSONArray("vectors").let { array ->
            (0 until array.length()).map { array.getJSONObject(it) }.single { it.getString("name") == "capture" }
        }
        val recipient = golden.getJSONObject("recipient").getString("publicKey")
        val ephemeral = vector.getJSONObject("ephemeral")
        val pair = Seal.KeyPair(ephemeral.getString("publicKey"), ephemeral.getString("privateKey"))
        val purpose = vector.getJSONObject("purpose")
        val aad = Seal.captureAad(purpose.getString("via"), purpose.getLong("at"))
        val iv = Base64Url.decode(vector.getString("iv"))
        val box = Seal.seal(recipient, vector.getString("plaintext"), aad, pair, iv)
        assertBox(vector.getJSONObject("box"), box)
    }

    @Test
    fun `phone vector opens on the phone seal key`() {
        val vector = golden.getJSONArray("vectors").let { array ->
            (0 until array.length()).map { array.getJSONObject(it) }.single { it.getString("name") == "phone" }
        }
        val phone = golden.getJSONObject("phone")
        val pair = Seal.KeyPair(phone.getString("publicKey"), phone.getString("privateKey"))
        val purpose = vector.getJSONObject("purpose")
        val aad = Seal.phoneAad(purpose.getString("device"), purpose.getString("nonce"))
        val boxJson = vector.getJSONObject("box")
        val box = Seal.Box(boxJson.getInt("v"), boxJson.getString("epk"), boxJson.getString("iv"), boxJson.getString("tag"), boxJson.getString("data"))
        assertEquals(golden.getJSONObject("unseal").getString("phonePlaintext"), Seal.unseal(pair, box, aad))
    }

    @Test
    fun `hkem vectors match TypeScript byte for byte`() {
        val vectors = suites.getJSONArray("hkem").objects()
        assertEquals(2, vectors.size)
        for (vector in vectors) {
            val keys = Hkem.keyPairFromSeed(hex(vector.getString("recipientSeed")))
            assertArrayEquals(hex(vector.getString("recipientPublic")), keys.public.toBytes())
            val context = hex(vector.getString("context"))
            val info = vector.getString("info")
            val sealed = Hkem.seal(keys.public, hex(vector.getString("plaintext")), context, info, scripted(vector.getString("ephemeralSecret"), vector.getString("mlkemRandom"), vector.getString("nonce")))
            assertArrayEquals(hex(vector.getString("enc")), sealed.encX25519 + sealed.encMlkem)
            assertArrayEquals(hex(vector.getString("ciphertext")), sealed.ciphertext)
            val key = Hkem.combine(hex(vector.getString("ssMlkem")), hex(vector.getString("ssX25519")), sealed.encX25519, sealed.encMlkem, keys.public, context, info)
            assertArrayEquals(hex(vector.getString("key")), key)
            assertArrayEquals(hex(vector.getString("plaintext")), Hkem.open(sealed, keys, context, info))
            assertNull(Hkem.open(sealed, keys, context + byteArrayOf(0), info))
        }
    }

    @Test
    fun `hybrid keyring boxes match TypeScript, and the phone opens its own`() {
        val hybrid = golden.getJSONObject("hybrid")
        for (name in listOf("recipient", "phone")) {
            val pair = pairOf(hybrid.getJSONObject(name))
            assertEquals(hybrid.getJSONObject(name).getString("pqPublic"), Seal.pqPublicKey(pair))
            assertTrue(Seal.pqKeyFits(pair.publicKey, hybrid.getJSONObject(name).getString("pqPublic")))
        }
        for (vector in hybrid.getJSONArray("vectors").objects()) {
            val to = hybrid.getJSONObject(if (vector.getString("name") == "phone") "phone" else "recipient")
            val random = vector.getJSONObject("random")
            val purpose = vector.getJSONObject("purpose")
            val aad = if (purpose.getString("kind") == "phone") Seal.phoneAad(purpose.getString("device"), purpose.getString("nonce")) else Seal.captureAad(purpose.getString("via"), purpose.getLong("at"))
            val queue = ArrayDeque(listOf("ephemeral", "mlkem", "nonce").map { Base64Url.decode(random.getString(it)) })
            val box = Seal.sealHybrid(to.getString("publicKey"), to.getString("pqPublic"), vector.getString("plaintext"), aad) { length -> queue.removeFirst().also { check(it.size == length) } }
            assertBox(vector.getJSONObject("box"), box)
            assertEquals(vector.getString("plaintext"), Seal.unseal(pairOf(to), Seal.Box.fromJson(vector.getJSONObject("box")), aad))
        }
    }

    @Test
    fun `a classical box is refused once the keyring has sealed hybrid, and a hybrid one needs the seed`() {
        val phone = golden.getJSONObject("phone")
        val classical = Seal.KeyPair(phone.getString("publicKey"), phone.getString("privateKey"))
        val vector = golden.getJSONArray("vectors").objects().single { it.getString("name") == "phone" }
        val purpose = vector.getJSONObject("purpose")
        val aad = Seal.phoneAad(purpose.getString("device"), purpose.getString("nonce"))
        assertThrows(Seal.DowngradeException::class.java) { Seal.unseal(classical, Seal.Box.fromJson(vector.getJSONObject("box")), aad, hybridOnly = true) }
        val hybridVector = golden.getJSONObject("hybrid").getJSONArray("vectors").objects().single { it.getString("name") == "phone" }
        assertThrows(IllegalStateException::class.java) { Seal.unseal(classical, Seal.Box.fromJson(hybridVector.getJSONObject("box")), aad) }
    }

    @Test
    fun `the phone fingerprint matches what the keyring shows`() {
        val expected = golden.getJSONObject("hybrid").getJSONObject("phoneFingerprint")
        val phone = golden.getJSONObject("hybrid").getJSONObject("phone")
        assertEquals(expected.getString("classical"), PhoneKeys.phoneFingerprint(expected.getString("presence"), phone.getString("publicKey"), null))
        assertEquals(expected.getString("hybrid"), PhoneKeys.phoneFingerprint(expected.getString("presence"), phone.getString("publicKey"), phone.getString("pqPublic")))
    }

    private fun pairOf(json: JSONObject) = Seal.KeyPair(json.getString("publicKey"), json.getString("privateKey"), json.optString("pq", "").takeIf { it.isNotEmpty() })

    private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }

    private fun hex(text: String): ByteArray = ByteArray(text.length / 2) { index -> text.substring(index * 2, index * 2 + 2).toInt(16).toByte() }

    // Hands out the given hex byte strings in order, refusing a request of another length, as the TypeScript test does.
    private fun scripted(vararg chunks: String): (Int) -> ByteArray {
        val queue = ArrayDeque(chunks.map { hex(it) })
        return { length -> queue.removeFirst().also { check(it.size == length) { "asked for $length bytes, had ${it.size}" } } }
    }

    private fun assertBox(expected: JSONObject, actual: Seal.Box) {
        assertEquals(expected.getInt("v"), actual.v)
        assertEquals(expected.getString("epk"), actual.epk)
        assertEquals(expected.getString("iv"), actual.iv)
        assertEquals(expected.getString("tag"), actual.tag)
        assertEquals(expected.getString("data"), actual.data)
        assertEquals(expected.optString("suite", "").takeIf { it.isNotEmpty() }, actual.suite)
        assertEquals(expected.optString("kem", "").takeIf { it.isNotEmpty() }, actual.kem)
    }
}
