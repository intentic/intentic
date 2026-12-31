package dev.intentic.app.secret

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * An AES-256 key generated inside the Android Keystore and never exported from it: [get] the one that wraps the core's
 * secret, [recoveryKeys] the one that wraps the recovery keys this phone keeps (recovery/KeptKeys.kt), apart so that neither
 * reads the other's file. Neither asks for user authentication: the core opens its store at every start, unattended,
 * including from a push; and a key bound to the screen lock would be voided, with every recovery key it wraps, the day the
 * lock is taken off. The lock is asked before a recovery key is shown instead (recovery/PhoneLock.kt).
 */
object KeystoreKey {
    private const val PROVIDER = "AndroidKeyStore"
    private const val CORE = "intentic-core-key"
    private const val RECOVERY_KEYS = "intentic-recovery-keys"

    fun get(): SecretKey = of(CORE)

    fun recoveryKeys(): SecretKey = of(RECOVERY_KEYS)

    @Synchronized
    private fun of(alias: String): SecretKey {
        val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }
}
