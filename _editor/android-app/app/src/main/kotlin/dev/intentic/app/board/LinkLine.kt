package dev.intentic.app.board

import android.content.Context
import android.net.ConnectivityManager
import android.os.SystemClock
import dev.intentic.app.R
import dev.intentic.app.core.LinkState

/** How a link that is not up yet stands, as the board's bar says it under the sandbox's name. */
enum class LinkWord {
    CONNECTING,
    RECONNECTING,
    OFFLINE,
    WAKING,
    ;

    /** A link that was up and fell, or a phone with no network, said in the warning's ink; the others are on their way. */
    val trouble: Boolean get() = this == RECONNECTING || this == OFFLINE

    fun say(context: Context, sandbox: String): String =
        when (this) {
            CONNECTING -> context.getString(R.string.sandbox_device_screen_connecting)
            RECONNECTING -> context.getString(R.string.desktop_desktop_reconnecting)
            OFFLINE -> context.getString(R.string.sandbox_diagnosis_offline_title)
            WAKING -> context.getString(R.string.sandbox_diagnosis_asleep_title, sandbox)
        }
}

/** The phone itself has no network, so no sandbox could answer and there is nothing wrong with this one. */
internal fun offline(context: Context): Boolean =
    context.getSystemService(ConnectivityManager::class.java).let { it != null && it.activeNetwork == null }

/**
 * The link's states as one steady word. The core tries again every few seconds and says each try as Connecting, so a link
 * that fell stays Reconnecting until it is up, or until the sandbox asks for something ([bannerOf]), which is no wait.
 * While the phone is [offline] it is that which is said instead, asked at each try.
 */
class LinkLine(private val clock: () -> Long = SystemClock::elapsedRealtime, private val offline: () -> Boolean) {
    private var sandbox: String? = null
    private var fell = false
    private var since: Long? = null

    /** How long a link that fell has been tried for in sight of its reader; null while there is none, or the phone itself has no network. */
    val silence: Long? get() = since?.let { clock() - it }

    /** Back in sight: what passed unseen was no wait of anybody's (the web's `useVisibleOutage`). */
    fun seen() {
        since = since?.let { clock() }
    }

    fun next(sandbox: String?, link: LinkState?): LinkWord? {
        if (sandbox != this.sandbox) {
            this.sandbox = sandbox
            fell = false
            since = null
        }
        if (link is LinkState.Reconnecting) fell = true else if (link != LinkState.Connecting) fell = false
        val word = when (link) {
            LinkState.Connecting, is LinkState.Reconnecting -> if (offline()) LinkWord.OFFLINE else if (fell) LinkWord.RECONNECTING else LinkWord.CONNECTING
            LinkState.Waking -> LinkWord.WAKING
            else -> null
        }
        since = if (word == LinkWord.RECONNECTING) since ?: clock() else null
        return word
    }
}
