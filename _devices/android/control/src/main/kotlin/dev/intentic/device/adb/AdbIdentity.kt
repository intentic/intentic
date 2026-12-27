package dev.intentic.device.adb

import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.util.Base64

/**
 * The RSA key this app shows the phone's debugging daemon, as a computer's `adbkey` does. The person lets it in once, by
 * typing the code Android shows; it is then in the phone's own list of paired devices, where they can forget it.
 */
interface AdbIdentity {
    val publicKey: RSAPublicKey

    /** The key's self-signed certificate, DER. The daemon reads the key out of it and nothing else. */
    val certificate: ByteArray

    /** A signature with the private key, ready for bytes: SHA-256, PSS padding, a 32-byte salt. */
    fun signature(): Signature
}

/** The public key as adb writes it into `adb_keys`: Android's RSA struct in base64, a space, and the name the phone lists. */
internal fun adbPublicKey(key: RSAPublicKey, name: String): String {
    val word = BigInteger.ONE.shiftLeft(32)
    val struct = ByteBuffer.allocate(4 + 4 + MODULUS_BYTES * 2 + 4).order(ByteOrder.LITTLE_ENDIAN)
    require(key.modulus.bitLength() == MODULUS_BYTES * 8) { "adb takes 2048-bit keys" }
    struct.putInt(MODULUS_BYTES / 4)
    // What Montgomery reduction needs, worked out ahead: -1/n mod 2^32, and below, R squared mod n.
    struct.putInt((word - key.modulus.mod(word).modInverse(word)).toInt())
    struct.put(littleEndian(key.modulus))
    struct.put(littleEndian(BigInteger.ONE.shiftLeft(MODULUS_BYTES * 8 * 2).mod(key.modulus)))
    struct.putInt(key.publicExponent.toInt())
    return "${Base64.getEncoder().encodeToString(struct.array())} $name"
}

private const val MODULUS_BYTES = 256

private fun littleEndian(value: BigInteger): ByteArray {
    val big = value.toByteArray()
    return ByteArray(MODULUS_BYTES) { index -> if (index < big.size) big[big.size - 1 - index] else 0 }
}
