package dev.intentic.device.adb

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import javax.security.auth.x500.X500Principal

/** The key in Android's Keystore, which signs with it and never hands it out. Made when the person first pairs, gone when they turn this off. */
object KeystoreIdentity : AdbIdentity {
    private const val ALIAS = "intentic_adb"
    private const val PROVIDER = "AndroidKeyStore"

    private val store: KeyStore by lazy { KeyStore.getInstance(PROVIDER).apply { load(null) } }

    override val publicKey: RSAPublicKey get() = shown().publicKey as RSAPublicKey
    override val certificate: ByteArray get() = shown().encoded

    // allow(crypto-primitives): adbd takes an RSA key and checks its TLS 1.3 signature, which it does as RSA-PSS
    override fun signature(): Signature = Signature.getInstance("SHA256withRSA/PSS").apply { initSign(store.getKey(ALIAS, null) as PrivateKey) }

    @Synchronized
    private fun shown(): java.security.cert.Certificate {
        if (!store.containsAlias(ALIAS)) {
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setKeySize(2048)
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PSS)
                .setCertificateSubject(X500Principal("CN=Intentic"))
                .build()
            // allow(crypto-primitives): adb's own key is RSA-2048, and its daemon knows no other
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, PROVIDER).apply { initialize(spec) }.generateKeyPair()
        }
        return store.getCertificate(ALIAS)
    }

    @Synchronized
    fun forget() = store.deleteEntry(ALIAS)
}
