package dev.intentic.device.remote

import org.json.JSONException
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** What a viewer's token opens. [iat] is 0 where the minter did not say. */
data class Claims(val subject: String, val exp: Long, val readOnly: Boolean, val iat: Long)

/** A token that opens nothing, and why, in words for a log. */
class TokenRefused(message: String) : Exception(message)

/**
 * The token a person's viewer opens the media socket with: `base64url(payload).base64url(HMAC-SHA256(key, payload))`, the
 * one format the sandbox's daemon mints for castd, for a computer's intentic-remoted and for this. The phone only checks it.
 */
class MediaTokens(key: String) {
    private val secret = SecretKeySpec(DECODER.decode(key.trimEnd('=')), ALGORITHM)

    /** The claims of a [token] that opens [subject] at [now], both in milliseconds since 1970. */
    fun check(token: String, subject: String, now: Long): Claims {
        val payload: ByteArray
        val tag: ByteArray
        try {
            payload = DECODER.decode(token.substringBefore('.'))
            tag = DECODER.decode(token.substringAfter('.', "!"))
        } catch (ignored: IllegalArgumentException) {
            throw TokenRefused("malformed token")
        }
        if (!MessageDigest.isEqual(Mac.getInstance(ALGORITHM).apply { init(secret) }.doFinal(payload), tag)) {
            throw TokenRefused("bad token signature")
        }
        val claims = try {
            JSONObject(String(payload, Charsets.UTF_8)).let { Claims(it.getString("s"), it.getLong("exp"), it.optBoolean("ro", false), it.optLong("iat", 0)) }
        } catch (ignored: JSONException) {
            throw TokenRefused("malformed token")
        }
        if (claims.subject != subject) {
            throw TokenRefused("token is for another session")
        }
        if (claims.exp <= now) {
            throw TokenRefused("token expired")
        }
        return claims
    }

    private companion object {
        const val ALGORITHM = "HmacSHA256"
        val DECODER: Base64.Decoder = Base64.getUrlDecoder()
    }
}
