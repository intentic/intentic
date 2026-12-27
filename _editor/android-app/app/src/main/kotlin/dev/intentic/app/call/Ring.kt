package dev.intentic.app.call

import android.content.Context
import android.content.Intent
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.web.PlaceLink

/**
 * Somebody calling now, as the relay's message says it (`{kind: "notify", call, callVideo?, callUntil}`): which call, and
 * never who, as no message carries a word. [until] is the daemon's clock, in epoch milliseconds, [url] the conversation it
 * stands in, and [tag] what the daemon's word that it is over comes under.
 */
data class Ring(val id: String, val video: Boolean, val until: Long, val tag: String, val sandbox: String, val url: String) {
    /**
     * How long it rings yet, by this phone's clock at [now]. The relay has Google drop a call that has stopped ringing, so
     * one that arrives already over is a phone whose clock runs ahead: how long it had as it was [sent] counts there. A
     * clock that runs behind never makes it ring past [LONGEST].
     */
    fun left(now: Long, sent: Long): Long {
        val left = until - now
        return (if (left > 0) left else until - sent).coerceIn(0, LONGEST)
    }

    /** Where Answer leads: the call's own page, which takes the call as it opens. */
    val answering: String
        get() {
            val route = url.substringBefore('#')
            return "$route${if ('?' in route) '&' else '?'}answer=1${url.substring(route.length)}"
        }

    /** The app opened on [answering], as any notification about a page of a sandbox opens it. */
    fun answer(context: Context): Intent =
        Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            PlaceLink(sandbox, PlaceLink.pathOf(answering)).into(this)
            putExtra(TAG, tag)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }

    fun into(intent: Intent): Intent = intent
        .putExtra(ID, id).putExtra(VIDEO, video).putExtra(UNTIL, until).putExtra(TAG, tag).putExtra(SANDBOX, sandbox).putExtra(URL, url)

    companion object {
        /** What the tag of every call's notification starts with. */
        const val CALL = "call-"

        /** Past the longest a call rings (`LIVE_RING_MS`, 45 s). */
        const val LONGEST = 60_000L

        private const val ID = "dev.intentic.app.call.id"
        private const val VIDEO = "dev.intentic.app.call.video"
        private const val UNTIL = "dev.intentic.app.call.until"
        private const val TAG = "dev.intentic.app.call.tag"
        private const val SANDBOX = "dev.intentic.app.call.sandbox"
        private const val URL = "dev.intentic.app.call.url"

        /** The call a message says rings, or null for every other message. */
        fun of(data: Map<String, String>): Ring? {
            return Ring(
                id = data["call"] ?: return null,
                video = data["callVideo"] == "true",
                until = data["callUntil"]?.toLongOrNull() ?: return null,
                tag = data["tag"] ?: return null,
                sandbox = data["sandbox"].orEmpty(),
                url = data["url"] ?: return null,
            )
        }

        fun of(intent: Intent): Ring? {
            return Ring(
                id = intent.getStringExtra(ID) ?: return null,
                video = intent.getBooleanExtra(VIDEO, false),
                until = intent.getLongExtra(UNTIL, 0),
                tag = tagged(intent) ?: return null,
                sandbox = intent.getStringExtra(SANDBOX).orEmpty(),
                url = intent.getStringExtra(URL) ?: return null,
            )
        }

        /** The ring [intent] answers ([answer]), by its tag. */
        fun tagged(intent: Intent): String? = intent.getStringExtra(TAG)
    }
}
