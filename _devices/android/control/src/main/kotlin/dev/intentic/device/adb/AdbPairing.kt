package dev.intentic.device.adb

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.InetAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** The code was not the one on the screen. Android goes on showing it and takes another try, until its window closes. */
class WrongPairingCode : IOException("the pairing code did not match")

/**
 * Pairs this app with the phone's own debugging daemon, as a computer does over wireless debugging: a TLS session, a
 * password exchange over it made of the six digits Android shows and the session's own key material ([Spake2]), and then
 * each side's name under the key that comes of it.
 */
internal object AdbPairing {
    private const val VERSION: Byte = 1
    private const val TYPE_SPAKE2: Byte = 0
    private const val TYPE_PEER_INFO: Byte = 1

    const val PEER_INFO_BYTES = 8192
    private const val MAX_PAYLOAD_BYTES = PEER_INFO_BYTES * 2
    private const val PEER_IS_KEY: Byte = 0
    private const val PEER_IS_GUID: Byte = 1

    /** Pairs over the daemon's pairing [port] and answers with the name it announces itself under from then on. */
    fun pair(port: Int, code: String, identity: AdbIdentity, name: String, timeoutMs: Int = 15_000): String =
        Socket().use { socket ->
            socket.connect(InetSocketAddress(InetAddress.getLoopbackAddress(), port), timeoutMs)
            socket.soTimeout = timeoutMs
            val tls = AdbTls(socket.getInputStream(), socket.getOutputStream(), identity)
            exchange(DataInputStream(tls.input), DataOutputStream(tls.output), Spake2(Spake2.Role.CLIENT, code.toByteArray(Charsets.US_ASCII) + tls.keyMaterial), adbPublicKey(identity.publicKey, name))
        }

    private fun exchange(input: DataInputStream, output: DataOutputStream, spake: Spake2, publicKey: String): String {
        write(output, TYPE_SPAKE2, spake.message)
        val theirs = read(input, TYPE_SPAKE2)
        val cipher = try {
            PairingCipher(spake.key(theirs))
        } catch (error: IllegalArgumentException) {
            throw IOException("the phone's debugging service sent no point of the curve", error)
        }
        write(output, TYPE_PEER_INFO, cipher.seal(peerInfo(PEER_IS_KEY, publicKey)))
        // A wrong code shows here: the daemon cannot open what we sent and hangs up, or its answer does not open.
        val info = try {
            cipher.open(read(input, TYPE_PEER_INFO))
        } catch (error: IOException) {
            throw WrongPairingCode()
        } catch (error: GeneralSecurityException) {
            throw WrongPairingCode()
        }
        if (info.size != PEER_INFO_BYTES || info[0] != PEER_IS_GUID) {
            throw IOException("the phone's debugging service did not say its name")
        }
        return String(info, 1, info.drop(1).indexOf(0).coerceAtLeast(0), Charsets.UTF_8)
    }

    fun peerInfo(type: Byte, text: String): ByteArray {
        val bytes = text.toByteArray(Charsets.UTF_8)
        require(bytes.size < PEER_INFO_BYTES - 1) { "too long for a peer info" }
        return ByteArray(PEER_INFO_BYTES).also {
            it[0] = type
            bytes.copyInto(it, 1)
        }
    }

    fun write(output: DataOutputStream, type: Byte, payload: ByteArray) {
        output.write(ByteBuffer.allocate(6 + payload.size).put(VERSION).put(type).putInt(payload.size).put(payload).array())
        output.flush()
    }

    fun read(input: DataInputStream, type: Byte): ByteArray {
        val version = input.readByte()
        val said = input.readByte()
        val size = input.readInt()
        if (version != VERSION || said != type || size !in 1..MAX_PAYLOAD_BYTES) {
            throw IOException("the phone's debugging service answered pairing with something else (version $version, type $said, $size bytes)")
        }
        return ByteArray(size).also(input::readFully)
    }
}

/** AES-128-GCM under a key drawn from the exchange, each direction counting its own messages. */
internal class PairingCipher(key: ByteArray) {
    private val aes = SecretKeySpec(expand(key), "AES")
    private var sealed = 0L
    private var opened = 0L

    fun seal(plain: ByteArray): ByteArray = cipher(Cipher.ENCRYPT_MODE, sealed++).doFinal(plain)

    fun open(cipherText: ByteArray): ByteArray = cipher(Cipher.DECRYPT_MODE, opened++).doFinal(cipherText)

    private fun cipher(mode: Int, sequence: Long): Cipher {
        val nonce = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN).putLong(sequence).array()
        return Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, aes, GCMParameterSpec(128, nonce)) }
    }

    /** HKDF-SHA256 with no salt, to the 16 bytes AES takes: one block of it. */
    private fun expand(key: ByteArray): ByteArray {
        val extracted = hmac(ByteArray(32), key)
        return hmac(extracted, "adb pairing_auth aes-128-gcm key".toByteArray(Charsets.US_ASCII) + 1).copyOf(16)
    }

    private fun hmac(key: ByteArray, message: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }.doFinal(message)
}
