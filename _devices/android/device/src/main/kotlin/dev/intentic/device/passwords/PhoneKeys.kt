package dev.intentic.device.passwords

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import dev.intentic.device.store.AesGcmBox
import dev.intentic.device.store.KeyValue
import dev.intentic.device.store.SecretBox
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/**
 * The phone's Passwords keys: an X25519 seal pair with its ML-KEM-1024 seed (private halves in [SecretBox]; the seed,
 * from 2026-12-01, is minted beside a pair made before) and an EC P-256 presence key in the Android Keystore that signs
 * only after the person's biometric or screen lock.
 */
class PhoneKeys(private val kv: KeyValue, private val box: SecretBox) {
    private var cachedSeal: Seal.KeyPair? = null
    private var cachedPresence: Pair<String, String>? = null

    data class Material(
        val deviceId: String,
        val label: String,
        val seal: Seal.KeyPair,
        val presenceSpkiBase64: String,
        val presenceFingerprint: String,
    ) {
        /** The seal key's hkem/1 public key, what `sealPq` carries to a keyring that showed its own post-quantum key. */
        val sealPq: String? by lazy { Seal.pqPublicKey(seal) }

        /** The fingerprint both screens show at pairing: over every key sent, so with `sealPq` only when it is sent. */
        fun pairingFingerprint(withPq: Boolean): String = phoneFingerprint(presenceSpkiBase64, seal.publicKey, if (withPq) sealPq else null)
    }

    @Synchronized
    fun load(context: Context, deviceId: String, label: String): Material {
        val presenceSpki = cachedPresence ?: loadPresenceSpki().also { cachedPresence = it }
        val seal = cachedSeal ?: (
            loadSeal()?.let { kept -> if (kept.pq == null) kept.copy(pq = Seal.newPqSeed()).also { saveSeal(it) } else kept }
                ?: Seal.newKeyPair().also { saveSeal(it) }
            ).also { cachedSeal = it }
        return Material(deviceId, label, seal, presenceSpki.first, presenceSpki.second)
    }

    fun signingSignature(context: Context): Signature {
        val store = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val entry = store.getEntry(PRESENCE_ALIAS, null) as KeyStore.PrivateKeyEntry
        // allow(crypto-primitives): the Android Keystore makes only EC and RSA keys behind the biometric or screen-lock gate: this presence key signs a person's yes, and nothing is encrypted to it
        return Signature.getInstance("SHA256withECDSA").apply { initSign(entry.privateKey) }
    }

    private fun loadSeal(): Seal.KeyPair? {
        val pub = kv.getString("passwords.seal.pub") ?: return null
        val sealed = kv.getString("passwords.seal.priv") ?: return null
        val priv = box.open(sealed) ?: return null
        val pq = kv.getString("passwords.seal.pq")?.let { box.open(it) }
        return Seal.KeyPair(pub, priv, pq)
    }

    private fun saveSeal(pair: Seal.KeyPair) {
        kv.putString("passwords.seal.pub", pair.publicKey)
        kv.putString("passwords.seal.priv", box.seal(pair.privateKey))
        pair.pq?.let { kv.putString("passwords.seal.pq", box.seal(it)) }
        cachedSeal = pair
    }

    private fun loadPresenceSpki(): Pair<String, String> {
        val store = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (!store.containsAlias(PRESENCE_ALIAS)) {
            generatePresenceKey()
        }
        val cert = store.getCertificate(PRESENCE_ALIAS)
        val spki = cert.publicKey.encoded
        val spkiBase64 = Base64.getEncoder().encodeToString(spki)
        val digest = MessageDigest.getInstance("SHA-256").digest(spki)
        return spkiBase64 to fingerprint(digest)
    }

    private fun generatePresenceKey() {
        // allow(crypto-primitives): makes that presence key; the Keystore offers EC or RSA behind the gate, no post-quantum scheme
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE)
        val builder = KeyGenParameterSpec.Builder(PRESENCE_ALIAS, KeyProperties.PURPOSE_SIGN)
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setUserAuthenticationRequired(true)
        if (Build.VERSION.SDK_INT >= 30) {
            builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        } else {
            @Suppress("DEPRECATION")
            builder.setUserAuthenticationValidityDurationSeconds(-1)
        }
        generator.initialize(builder.build())
        generator.generateKeyPair()
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val PRESENCE_ALIAS = "intentic_passwords_presence"

        /** Groups of four hex digits, like the keyring shows its own fingerprint. */
        fun fingerprint(raw: ByteArray): String {
            val hex = raw.take(8).joinToString("") { byte -> "%02X".format(byte) }
            return hex.chunked(4).joinToString("-")
        }

        private const val PHONE_FINGERPRINT_LABEL = "intentic-keyring/phone-fingerprint/v2\u0000"

        /**
         * The phone's fingerprint as the keyring's pairing prompt shows it (`keyring-seal.ts` `phoneFingerprint`): the
         * first 8 bytes of SHA-256 over the presence key's DER before post-quantum keys; with the seal key's post-quantum
         * half, the whole SHA-256 over the presence key, the seal key and that half.
         */
        fun phoneFingerprint(presenceSpkiBase64: String, seal: String, sealPq: String?): String {
            val presence = Base64.getDecoder().decode(presenceSpkiBase64)
            if (sealPq == null) {
                return fingerprint(MessageDigest.getInstance("SHA-256").digest(presence))
            }
            val digest = MessageDigest.getInstance("SHA-256").run {
                update(PHONE_FINGERPRINT_LABEL.toByteArray(Charsets.UTF_8))
                update(presence)
                update(Base64Url.decode(seal))
                update(Base64Url.decode(sealPq))
                digest()
            }
            return digest.joinToString("") { byte -> "%02X".format(byte) }.chunked(4).joinToString("-")
        }
    }
}
