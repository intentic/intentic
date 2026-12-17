package dev.intentic.device.passwords

import org.bouncycastle.crypto.agreement.X25519Agreement
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.bouncycastle.pqc.crypto.mlkem.MLKEMExtractor
import org.bouncycastle.pqc.crypto.mlkem.MLKEMGenerator
import org.bouncycastle.pqc.crypto.mlkem.MLKEMParameters
import org.bouncycastle.pqc.crypto.mlkem.MLKEMPrivateKeyParameters
import org.bouncycastle.pqc.crypto.mlkem.MLKEMPublicKeyParameters
import java.security.MessageDigest
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * hkem/1 (`docs/architecture/cryptography.md`), the port of `_shared/sandbox-contract/src/protocol/crypto/hkem.ts`:
 * an ephemeral X25519 exchange and an ML-KEM-1024 encapsulation to the receiver's two keys, both secrets in one key,
 *
 *   ikm  = ss_mlkem ‖ ss_x25519
 *   salt = SHA-256("intentic-hkem/1\0" ‖ ct_x25519 ‖ pk_x25519 ‖ SHA-256(ct_mlkem) ‖ SHA-256(pk_mlkem) ‖ SHA-256(context))
 *   key  = HKDF-SHA256(ikm, salt, info, 32)
 *
 * then AES-256-GCM under a 12-byte nonce with `context` as associated data. BouncyCastle's lightweight API (1.79 has
 * ML-KEM with keys from a seed and encapsulation from given randomness), held to `golden/crypto-suites.json`.
 */
object Hkem {
    const val SUITE = "hkem/1"
    const val X25519_BYTES = 32
    const val MLKEM_SEED_BYTES = 64
    const val MLKEM_PUBLIC_BYTES = 1568
    const val MLKEM_CIPHERTEXT_BYTES = 1568
    const val SEED_BYTES = X25519_BYTES + MLKEM_SEED_BYTES
    const val PUBLIC_BYTES = X25519_BYTES + MLKEM_PUBLIC_BYTES
    const val NONCE_BYTES = 12
    const val TAG_BYTES = 16
    private const val SALT_LABEL = "intentic-hkem/1\u0000"
    private val PARAMS = MLKEMParameters.ml_kem_1024

    class PublicKey(val x25519: ByteArray, val mlkem1024: ByteArray) {
        /** X25519's first, as a wire field carries it. */
        fun toBytes(): ByteArray = x25519 + mlkem1024
    }

    class KeyPair(val public: PublicKey, val x25519: ByteArray, internal val mlkem: MLKEMPrivateKeyParameters)

    class Sealed(val encX25519: ByteArray, val encMlkem: ByteArray, val nonce: ByteArray, val ciphertext: ByteArray)

    /** The key pair a 96-byte seed derives: the X25519 secret is its first 32 bytes, ML-KEM-1024's d ‖ z the rest. */
    fun keyPairFromSeed(seed: ByteArray): KeyPair {
        require(seed.size == SEED_BYTES) { "hkem/1: the seed is ${seed.size} bytes, not $SEED_BYTES" }
        val xSecret = seed.copyOfRange(0, X25519_BYTES)
        val mlkem = MLKEMPrivateKeyParameters(PARAMS, seed.copyOfRange(X25519_BYTES, SEED_BYTES))
        val xPublic = X25519PrivateKeyParameters(xSecret, 0).generatePublicKey().encoded
        return KeyPair(PublicKey(xPublic, mlkem.publicKey), xSecret, mlkem)
    }

    /** The public key a wire field's bytes stand for, or null when they are the wrong length. */
    fun publicFromBytes(bytes: ByteArray): PublicKey? =
        if (bytes.size == PUBLIC_BYTES) PublicKey(bytes.copyOfRange(0, X25519_BYTES), bytes.copyOfRange(X25519_BYTES, PUBLIC_BYTES)) else null

    fun salt(encX25519: ByteArray, encMlkem: ByteArray, to: PublicKey, context: ByteArray): ByteArray =
        sha256(SALT_LABEL.toByteArray(Charsets.UTF_8) + encX25519 + to.x25519 + sha256(encMlkem) + sha256(to.mlkem1024) + sha256(context))

    fun combine(ssMlkem: ByteArray, ssX25519: ByteArray, encX25519: ByteArray, encMlkem: ByteArray, to: PublicKey, context: ByteArray, info: String): ByteArray {
        val hkdf = HKDFBytesGenerator(SHA256Digest())
        hkdf.init(HKDFParameters(ssMlkem + ssX25519, salt(encX25519, encMlkem, to, context), info.toByteArray(Charsets.UTF_8)))
        return ByteArray(32).also { hkdf.generateBytes(it, 0, 32) }
    }

    /**
     * Seals `plaintext` to `to`. `random` hands out, in order, the 32-byte ephemeral X25519 secret, 32 bytes of ML-KEM
     * encapsulation randomness and the 12-byte nonce, as the TypeScript suite asks for them, so a test can script them.
     */
    fun seal(to: PublicKey, plaintext: ByteArray, context: ByteArray, info: String, random: (Int) -> ByteArray): Sealed {
        require(to.x25519.size == X25519_BYTES && to.mlkem1024.size == MLKEM_PUBLIC_BYTES) { "hkem/1: the receiver's key is malformed" }
        val ephemeral = X25519PrivateKeyParameters(random(X25519_BYTES), 0)
        val encapsulated = MLKEMGenerator(null).internalGenerateEncapsulated(MLKEMPublicKeyParameters(PARAMS, to.mlkem1024), random(32))
        val encX25519 = ephemeral.generatePublicKey().encoded
        val encMlkem = encapsulated.encapsulation
        val key = combine(encapsulated.secret, x25519(ephemeral, to.x25519), encX25519, encMlkem, to, context, info)
        val nonce = random(NONCE_BYTES)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BYTES * 8, nonce))
        cipher.updateAAD(context)
        return Sealed(encX25519, encMlkem, nonce, cipher.doFinal(plaintext))
    }

    /** The plaintext, or null when the box is not for these keys, this context and this info, or was changed. */
    fun open(sealed: Sealed, keys: KeyPair, context: ByteArray, info: String): ByteArray? {
        if (sealed.encX25519.size != X25519_BYTES || sealed.encMlkem.size != MLKEM_CIPHERTEXT_BYTES || sealed.nonce.size != NONCE_BYTES || sealed.ciphertext.size < TAG_BYTES) {
            return null
        }
        return try {
            val ssMlkem = MLKEMExtractor(keys.mlkem).extractSecret(sealed.encMlkem)
            val ssX = x25519(X25519PrivateKeyParameters(keys.x25519, 0), sealed.encX25519)
            val key = combine(ssMlkem, ssX, sealed.encX25519, sealed.encMlkem, keys.public, context, info)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BYTES * 8, sealed.nonce))
            cipher.updateAAD(context)
            cipher.doFinal(sealed.ciphertext)
        } catch (error: AEADBadTagException) {
            null
        } catch (error: IllegalStateException) {
            // BouncyCastle's X25519 refuses a low-order point; no key derives from it.
            null
        }
    }

    private fun x25519(secret: X25519PrivateKeyParameters, peer: ByteArray): ByteArray {
        val agreement = X25519Agreement()
        agreement.init(secret)
        return ByteArray(agreement.agreementSize).also { agreement.calculateAgreement(X25519PublicKeyParameters(peer, 0), it, 0) }
    }

    private fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)
}
