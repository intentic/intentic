package dev.intentic.device.passwords

// allow(crypto-primitives): the classical v1 box, for a keyring that has shown no hkem/1 key (rule 5); sealHybrid takes Hkem.kt once it has
import org.bouncycastle.crypto.agreement.X25519Agreement
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.json.JSONObject
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

/**
 * The keyring's sealed boxes, matching `_shared/sandbox-contract/src/policy/keyring-seal.ts`. Two suites: the classical
 * one, X25519 → HKDF-SHA256 → AES-256-GCM, for a receiver that never showed a post-quantum key; and hkem/1 ([Hkem]),
 * X25519 and ML-KEM-1024 in one key, in the same fields plus `suite` and `kem` (the ML-KEM ciphertext), whenever the
 * receiver did. BouncyCastle provides X25519 on API 26; the platform's `KeyAgreement("XDH")` only arrives at API 31,
 * below this app's minSdk.
 */
object Seal {
    private const val SEAL_INFO = "intentic-keyring/seal/v1"
    private const val SEAL_INFO_HYBRID = "intentic-keyring/seal/v2"
    private const val TAG_BITS = 128
    private val random = SecureRandom()

    data class Box(
        val v: Int,
        val epk: String,
        val iv: String,
        val tag: String,
        val data: String,
        val suite: String? = null,
        val kem: String? = null,
    ) {
        val hybrid: Boolean get() = suite != null || kem != null

        fun toJson(): JSONObject = JSONObject().put("v", v).put("epk", epk).put("iv", iv).put("tag", tag).put("data", data).apply {
            suite?.let { put("suite", it) }
            kem?.let { put("kem", it) }
        }

        companion object {
            fun fromJson(json: JSONObject): Box = Box(
                v = json.getInt("v"),
                epk = json.getString("epk"),
                iv = json.getString("iv"),
                tag = json.getString("tag"),
                data = json.getString("data"),
                suite = json.optString("suite", "").takeIf { it.isNotEmpty() },
                kem = json.optString("kem", "").takeIf { it.isNotEmpty() },
            )
        }
    }

    /** A sealing pair, both halves raw base64url; `pq` is ML-KEM-1024's 64-byte seed, which opens hybrid boxes. */
    data class KeyPair(val publicKey: String, val privateKey: String, val pq: String? = null)

    /** A box went classical from a keyring that has sealed hybrid to this phone before (the no-downgrade rule). */
    class DowngradeException : Exception("a classical box came from a keyring that seals post-quantum boxes to this phone")

    fun newKeyPair(): KeyPair {
        // BouncyCastle draws and clamps the scalar itself, as Node's generateKeyPairSync("x25519") does.
        val private = X25519PrivateKeyParameters(random)
        return KeyPair(Base64Url.encode(private.generatePublicKey().encoded), Base64Url.encode(private.encoded), newPqSeed())
    }

    fun newPqSeed(): String = Base64Url.encode(ByteArray(Hkem.MLKEM_SEED_BYTES).also { random.nextBytes(it) })

    private fun hkemPairOf(pair: KeyPair): Hkem.KeyPair? {
        val pq = pair.pq ?: return null
        val keys = Hkem.keyPairFromSeed(Base64Url.decode(pair.privateKey) + Base64Url.decode(pq))
        check(Base64Url.encode(keys.public.x25519) == pair.publicKey) { "the seal pair's halves do not belong together" }
        return keys
    }

    /** The pair's hkem/1 public key, X25519's first, base64url: what `sealPq` publishes. Null without a seed. */
    fun pqPublicKey(pair: KeyPair): String? = hkemPairOf(pair)?.let { Base64Url.encode(it.public.toBytes()) }

    /** Whether `pq` is an hkem/1 public key whose X25519 half is `key`. One that is not is never sealed to. */
    fun pqKeyFits(key: String, pq: String): Boolean {
        val parsed = runCatching { Hkem.publicFromBytes(Base64Url.decode(pq)) }.getOrNull() ?: return false
        return Base64Url.encode(parsed.x25519) == key
    }

    /** Sealed for `purposeAad` to `recipientPublic`: hybrid when the recipient showed its post-quantum key `recipientPq`. */
    fun sealRandom(recipientPublic: String, recipientPq: String?, plaintext: String, purposeAad: ByteArray): Box {
        if (recipientPq != null) {
            return sealHybrid(recipientPublic, recipientPq, plaintext, purposeAad) { length -> ByteArray(length).also { random.nextBytes(it) } }
        }
        val ephemeral = newKeyPair()
        val iv = ByteArray(12).also { random.nextBytes(it) }
        return seal(recipientPublic, plaintext, purposeAad, ephemeral, iv)
    }

    fun sealHybrid(recipientPublic: String, recipientPq: String, plaintext: String, purposeAad: ByteArray, randomBytes: (Int) -> ByteArray): Box {
        require(pqKeyFits(recipientPublic, recipientPq)) { "the receiver's post-quantum key does not belong with its X25519 key" }
        val to = Hkem.publicFromBytes(Base64Url.decode(recipientPq)) ?: error("the receiver's post-quantum key is malformed")
        val sealed = Hkem.seal(to, plaintext.toByteArray(Charsets.UTF_8), purposeAad, SEAL_INFO_HYBRID, randomBytes)
        val split = sealed.ciphertext.size - Hkem.TAG_BYTES
        return Box(
            v = 1,
            epk = Base64Url.encode(sealed.encX25519),
            iv = Base64Url.encode(sealed.nonce),
            tag = Base64Url.encode(sealed.ciphertext.copyOfRange(split, sealed.ciphertext.size)),
            data = Base64Url.encode(sealed.ciphertext.copyOfRange(0, split)),
            suite = Hkem.SUITE,
            kem = Base64Url.encode(sealed.encMlkem),
        )
    }

    fun seal(recipientPublic: String, plaintext: String, purposeAad: ByteArray, ephemeral: KeyPair, iv: ByteArray): Box {
        val shared = x25519Shared(Base64Url.decode(ephemeral.privateKey), Base64Url.decode(recipientPublic))
        val key = boxKey(shared, ephemeral.publicKey, recipientPublic)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(purposeAad)
        val encrypted = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val tagLen = 16
        val data = encrypted.copyOf(encrypted.size - tagLen)
        val tag = encrypted.copyOfRange(encrypted.size - tagLen, encrypted.size)
        return Box(1, ephemeral.publicKey, Base64Url.encode(iv), Base64Url.encode(tag), Base64Url.encode(data))
    }

    /**
     * Opens a box sealed to `pair` for `purposeAad`, in whichever suite it names. `hybridOnly` refuses a classical box,
     * for one from a keyring that has sealed hybrid to this phone before; throws on any way of not opening.
     */
    fun unseal(pair: KeyPair, box: Box, purposeAad: ByteArray, hybridOnly: Boolean = false): String {
        if (box.hybrid) {
            return unsealHybrid(pair, box, purposeAad)
        }
        if (hybridOnly) {
            throw DowngradeException()
        }
        val shared = x25519Shared(Base64Url.decode(pair.privateKey), Base64Url.decode(box.epk))
        val key = boxKey(shared, box.epk, pair.publicKey)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            javax.crypto.spec.SecretKeySpec(key, "AES"),
            GCMParameterSpec(TAG_BITS, Base64Url.decode(box.iv)),
        )
        cipher.updateAAD(purposeAad)
        val combined = Base64Url.decode(box.data) + Base64Url.decode(box.tag)
        return String(cipher.doFinal(combined), Charsets.UTF_8)
    }

    private fun unsealHybrid(pair: KeyPair, box: Box, purposeAad: ByteArray): String {
        require(box.suite == Hkem.SUITE && box.kem != null) { "a post-quantum box names no suite this build opens" }
        val keys = hkemPairOf(pair) ?: throw IllegalStateException("a post-quantum box arrived for a key with no post-quantum half")
        val sealed = Hkem.Sealed(
            encX25519 = Base64Url.decode(box.epk),
            encMlkem = Base64Url.decode(box.kem),
            nonce = Base64Url.decode(box.iv),
            ciphertext = Base64Url.decode(box.data) + Base64Url.decode(box.tag),
        )
        val opened = Hkem.open(sealed, keys, purposeAad, SEAL_INFO_HYBRID) ?: throw IllegalStateException("the box does not open for this key and purpose")
        return String(opened, Charsets.UTF_8)
    }

    fun captureAad(via: String, at: Long): ByteArray = "capture\u0000$via\u0000$at".toByteArray(Charsets.UTF_8)

    fun phoneAad(device: String, nonce: String): ByteArray = "phone\u0000$device\u0000$nonce".toByteArray(Charsets.UTF_8)

    private fun x25519Shared(privateKey: ByteArray, publicKey: ByteArray): ByteArray {
        // allow(crypto-primitives): X25519 alone for the v1 box only, sealed to or opened from a keyring that has shown no hkem/1 key (rule 5)
        val agreement = X25519Agreement()
        agreement.init(X25519PrivateKeyParameters(privateKey, 0))
        val shared = ByteArray(agreement.agreementSize)
        agreement.calculateAgreement(X25519PublicKeyParameters(publicKey, 0), shared, 0)
        return shared
    }

    private fun boxKey(shared: ByteArray, epk: String, recipient: String): ByteArray {
        val salt = Base64Url.decode(epk) + Base64Url.decode(recipient)
        val hkdf = HKDFBytesGenerator(SHA256Digest())
        hkdf.init(HKDFParameters(shared, salt, SEAL_INFO.toByteArray(Charsets.UTF_8)))
        return ByteArray(32).also { hkdf.generateBytes(it, 0, 32) }
    }
}
