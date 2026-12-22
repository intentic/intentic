package dev.intentic.device.rules

import dev.intentic.device.store.KeyValue
import java.security.MessageDigest
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * The recovery code, checked with no sandbox to ask: PBKDF2-HMAC-SHA256 over the digits typed, compared with what the policy
 * carried. The phone never holds the code, so nothing on it can show it.
 */
object Recovery {
    fun matches(typed: String, against: RecoveryHash): Boolean {
        // Written down in groups, typed with the spaces or dashes somebody saw: only the digits are the code.
        val digits = typed.filter { it in '0'..'9' }
        if (digits.isEmpty()) {
            return false
        }
        val spec = PBEKeySpec(digits.toCharArray(), against.salt, against.iterations, against.hash.size * 8)
        val derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        return MessageDigest.isEqual(derived, against.hash)
    }
}

/**
 * How soon the next try at the recovery code may come. The first few are free, since people mistype; after that each wrong
 * one doubles the wait. Kept across restarts, so restarting the phone buys nothing.
 */
class TryLimit(private val kv: KeyValue, private val clock: RuleClock) {
    /** Milliseconds until another try is taken, 0 for now. */
    fun waitMs(): Long {
        val delay = delayAfter(kv.getLong(WRONG, 0))
        val since = clock.wall() - kv.getLong(LAST, 0)
        // A clock moved back past the last try starts the wait over rather than ending it.
        return if (since < 0) delay else maxOf(0, delay - since)
    }

    fun wrong() {
        kv.putLong(WRONG, kv.getLong(WRONG, 0) + 1)
        kv.putLong(LAST, clock.wall())
    }

    fun clear() {
        kv.putLong(WRONG, 0)
        kv.putLong(LAST, 0)
    }

    companion object {
        private const val WRONG = "recovery.wrong"
        private const val LAST = "recovery.last"
        private const val FREE = 3
        private const val FIRST_MS = 30_000L
        private const val LONGEST_MS = 60 * 60_000L

        fun delayAfter(wrong: Long): Long = if (wrong < FREE) 0 else minOf(LONGEST_MS, FIRST_MS shl minOf(20L, wrong - FREE).toInt())
    }
}
