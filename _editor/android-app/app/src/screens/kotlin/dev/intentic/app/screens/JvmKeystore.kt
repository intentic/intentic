package dev.intentic.app.screens

import android.security.keystore.KeyGenParameterSpec
import java.io.InputStream
import java.io.OutputStream
import java.security.Key
import java.security.KeyStoreSpi
import java.security.Provider
import java.security.SecureRandom
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.util.Collections
import java.util.Date
import java.util.Enumeration
import javax.crypto.KeyGenerator
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey

/**
 * The Android Keystore, which the JVM has not: AES keys kept in memory for as long as the screens take to draw. The app
 * will not start without the one that wraps its core's secret.
 */
class JvmKeystore : Provider("AndroidKeyStore", 1.0, "keys in memory, for drawing screens") {
    init {
        put("KeyStore.AndroidKeyStore", Store::class.java.name)
        put("KeyGenerator.AES", Aes::class.java.name)
    }

    class Aes : KeyGeneratorSpi() {
        private var alias = ""

        override fun engineInit(params: AlgorithmParameterSpec, random: SecureRandom?) {
            alias = (params as KeyGenParameterSpec).keystoreAlias
        }

        override fun engineInit(random: SecureRandom?) = Unit
        override fun engineInit(keysize: Int, random: SecureRandom?) = Unit
        override fun engineGenerateKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(AES_BITS) }.generateKey().also { KEYS[alias] = it }
    }

    class Store : KeyStoreSpi() {
        override fun engineGetKey(alias: String, password: CharArray?): Key? = KEYS[alias]
        override fun engineContainsAlias(alias: String) = alias in KEYS
        override fun engineIsKeyEntry(alias: String) = alias in KEYS
        override fun engineAliases(): Enumeration<String> = Collections.enumeration(KEYS.keys.toList())
        override fun engineSize() = KEYS.size
        override fun engineLoad(stream: InputStream?, password: CharArray?) = Unit
        override fun engineStore(stream: OutputStream?, password: CharArray?) = Unit
        override fun engineGetCertificate(alias: String): Certificate? = null
        override fun engineGetCertificateChain(alias: String): Array<Certificate>? = null
        override fun engineGetCertificateAlias(cert: Certificate?): String? = null
        override fun engineIsCertificateEntry(alias: String) = false
        override fun engineGetCreationDate(alias: String) = Date(0)
        override fun engineSetKeyEntry(alias: String, key: Key, password: CharArray?, chain: Array<out Certificate>?) = Unit
        override fun engineSetKeyEntry(alias: String, key: ByteArray?, chain: Array<out Certificate>?) = Unit
        override fun engineSetCertificateEntry(alias: String, cert: Certificate?) = Unit
        override fun engineDeleteEntry(alias: String) = Unit.also { KEYS.remove(alias) }
    }

    private companion object {
        const val AES_BITS = 256
        val KEYS: MutableMap<String, Key> = Collections.synchronizedMap(LinkedHashMap())
    }
}
