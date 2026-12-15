package dev.intentic.app.newagent

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.ui.MainActivity
import java.util.concurrent.Executors

/**
 * The launcher's dynamic shortcuts (redesign area 6): the last [KEEP] conversations opened, newest first, each a link
 * to its agent on its sandbox that MainActivity opens natively (the App Link's route, `web/AgentLink.kt`). The static
 * ones, New agent and Dictate to a new agent, are `shortcuts.xml`'s. Pushed off the main thread: the shortcut service
 * is another process, and a conversation's first frame does not wait on it.
 */
object Shortcuts {
    private const val KEEP = 3
    private const val PREFIX = "agent:"
    private const val TAG = "Shortcuts"
    private val worker = Executors.newSingleThreadExecutor()

    /** [agent]'s conversation was opened on [sandbox] (its title [title]): first among the shortcuts, the fourth gone. */
    fun opened(context: Context, agent: String, title: String, sandbox: String?) {
        val app = context.applicationContext
        worker.execute {
            try {
                val shortcut = ShortcutInfoCompat.Builder(app, PREFIX + agent)
                    .setShortLabel(title)
                    .setLongLabel(title)
                    .setIcon(IconCompat.createWithResource(app, R.drawable.shortcut_agent))
                    .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse(link(agent, sandbox)), app, MainActivity::class.java))
                    .setRank(0)
                    .build()
                // The pushed one goes before the rest at rank 0, and the service numbers them again in that order.
                ShortcutManagerCompat.pushDynamicShortcut(app, shortcut)
                val stale = ShortcutManagerCompat.getDynamicShortcuts(app)
                    .filter { it.id.startsWith(PREFIX) }
                    .sortedBy { it.rank }
                    .drop(KEEP)
                    .map { it.id }
                if (stale.isNotEmpty()) ShortcutManagerCompat.removeDynamicShortcuts(app, stale)
            } catch (error: IllegalStateException) {
                // The service refuses past its rate limit, while the app is in the background; the next open pushes again.
                Log.w(TAG, "a shortcut was not pushed", error)
            } catch (error: IllegalArgumentException) {
                Log.w(TAG, "a shortcut was not pushed", error)
            }
        }
    }

    /** The web's own address of [agent] on [sandbox] (`/s/<sandbox>/agents/<id>`), which names the sandbox by its id. */
    internal fun link(agent: String, sandbox: String?): String {
        val base = BuildConfig.WEB_URL.trimEnd('/')
        val path = "/agents/${Uri.encode(agent)}"
        return if (sandbox == null) base + path else "$base/s/${Uri.encode(sandbox)}$path"
    }
}
