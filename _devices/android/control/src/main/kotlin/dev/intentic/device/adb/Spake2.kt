package dev.intentic.device.adb

import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom

/** Points of edwards25519, as far as [Spake2] needs them. Not constant-time: see there. */
internal object Edwards {
    private val P: BigInteger = BigInteger.ONE.shiftLeft(255) - BigInteger.valueOf(19)
    val ORDER: BigInteger = BigInteger.ONE.shiftLeft(252) + BigInteger("27742317777372353535851937790883648493")
    private val D: BigInteger = (BigInteger.valueOf(-121665) * BigInteger.valueOf(121666).modInverse(P)).mod(P)
    private val D2: BigInteger = D.shiftLeft(1).mod(P)
    private val SQRT_MINUS_ONE: BigInteger = BigInteger.valueOf(2).modPow((P - BigInteger.ONE).shiftRight(2), P)

    /** x = X/Z, y = Y/Z, T = XY/Z. */
    class Point(val x: BigInteger, val y: BigInteger, val z: BigInteger, val t: BigInteger)

    private val IDENTITY = Point(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO)
    val BASE: Point = decode(littleEndian((BigInteger.valueOf(4) * BigInteger.valueOf(5).modInverse(P)).mod(P)))

    fun add(a: Point, b: Point): Point {
        val aa = ((a.y - a.x) * (b.y - b.x)).mod(P)
        val bb = ((a.y + a.x) * (b.y + b.x)).mod(P)
        val cc = (a.t * D2 * b.t).mod(P)
        val dd = (a.z * b.z).shiftLeft(1).mod(P)
        val e = bb - aa
        val f = dd - cc
        val g = dd + cc
        val h = bb + aa
        return Point((e * f).mod(P), (g * h).mod(P), (f * g).mod(P), (e * h).mod(P))
    }

    fun negate(a: Point): Point = Point(a.x.negate().mod(P), a.y, a.z, a.t.negate().mod(P))

    fun multiply(scalar: BigInteger, point: Point): Point {
        var sum = IDENTITY
        for (bit in scalar.bitLength() - 1 downTo 0) {
            sum = add(sum, sum)
            if (scalar.testBit(bit)) {
                sum = add(sum, point)
            }
        }
        return sum
    }

    fun encode(point: Point): ByteArray {
        val inverse = point.z.modInverse(P)
        val x = (point.x * inverse).mod(P)
        val bytes = littleEndian((point.y * inverse).mod(P))
        if (x.testBit(0)) {
            bytes[31] = (bytes[31].toInt() or 0x80).toByte()
        }
        return bytes
    }

    /** Throws [IllegalArgumentException] for 32 bytes that name no point of the curve. */
    fun decode(bytes: ByteArray): Point {
        require(bytes.size == 32) { "a point is 32 bytes" }
        val odd = bytes[31].toInt() and 0x80 != 0
        val y = fromLittleEndian(bytes.copyOf().also { it[31] = (it[31].toInt() and 0x7f).toByte() })
        val yy = (y * y).mod(P)
        val square = ((yy - BigInteger.ONE) * (D * yy + BigInteger.ONE).modInverse(P)).mod(P)
        var x = square.modPow((P + BigInteger.valueOf(3)).shiftRight(3), P)
        if ((x * x - square).mod(P).signum() != 0) {
            x = (x * SQRT_MINUS_ONE).mod(P)
        }
        require(y < P && (x * x - square).mod(P).signum() == 0) { "not a point of the curve" }
        if (x.testBit(0) != odd) {
            x = x.negate().mod(P)
        }
        return Point(x, y, BigInteger.ONE, (x * y).mod(P))
    }

    fun fromLittleEndian(bytes: ByteArray): BigInteger = BigInteger(1, bytes.reversedArray())

    private fun littleEndian(value: BigInteger): ByteArray {
        val big = value.toByteArray()
        return ByteArray(32) { index -> if (index < big.size) big[big.size - 1 - index] else 0 }
    }
}

/**
 * The password exchange Android's debugging daemon pairs with, as BoringSSL's spake25519.cc writes it (the daemon links
 * that file, and its M, N and transcript are its own, not RFC 9382's). Each side sends one point, and both arrive at one
 * key when they used the same password.
 *
 * The arithmetic is not constant-time. The password holds a six-digit code that Android shows for one pairing and takes
 * a few guesses at, together with key material of a TLS session that never leaves the phone, so timing it buys nothing.
 */
internal class Spake2(private val role: Role, password: ByteArray, random: SecureRandom = SecureRandom()) {
    /** Who the daemon says is who: the names it was built with, each with the zero byte that ends it in C. */
    enum class Role(name: String) {
        CLIENT("adb pair client\u0000"),
        SERVER("adb pair server\u0000"),
        ;

        val bytes: ByteArray = name.toByteArray(Charsets.US_ASCII)
    }

    private val passwordHash = sha512(password)
    private val passwordScalar = clearCofactor(Edwards.fromLittleEndian(passwordHash).mod(Edwards.ORDER))

    // A multiple of eight, so a small-order part of the other side's point drops out of the shared one.
    private val secret = Edwards.fromLittleEndian(ByteArray(64).also(random::nextBytes)).mod(Edwards.ORDER).shiftLeft(3)

    /** What to send the other side. */
    val message: ByteArray = Edwards.encode(
        Edwards.add(Edwards.multiply(secret, Edwards.BASE), Edwards.multiply(passwordScalar, if (role == Role.CLIENT) M else N)),
    )

    /** The 64-byte key both sides hold, from what the other side sent. A wrong password shows only when that key opens nothing. */
    fun key(theirs: ByteArray): ByteArray {
        val masked = Edwards.decode(theirs)
        val mask = Edwards.multiply(passwordScalar, if (role == Role.CLIENT) N else M)
        val shared = Edwards.encode(Edwards.multiply(secret, Edwards.add(masked, Edwards.negate(mask))))
        val sent = if (role == Role.CLIENT) listOf(message, theirs) else listOf(theirs, message)
        val digest = MessageDigest.getInstance("SHA-512")
        for (part in listOf(Role.CLIENT.bytes, Role.SERVER.bytes) + sent + listOf(shared, passwordHash)) {
            digest.update(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(part.size.toLong()).array())
            digest.update(part)
        }
        return digest.digest()
    }

    companion object {
        private val M = Edwards.decode(hex("5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e"))
        private val N = Edwards.decode(hex("10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778"))

        /** The scalar plus the multiple of the group's order that makes it one of eight, as BoringSSL adds it. */
        private fun clearCofactor(scalar: BigInteger): BigInteger {
            var cleared = scalar
            for (bit in 0..2) {
                if (cleared.testBit(bit)) {
                    cleared += Edwards.ORDER.shiftLeft(bit)
                }
            }
            return cleared
        }

        private fun sha512(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-512").digest(bytes)

        private fun hex(text: String): ByteArray = ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    }
}
