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
import dev.intentic.app.web.AgentLink
import java.util.concurrent.Executors

/**
 * The launcher's dynamic shortcuts (redesign area 6): the last [KEEP] conversations opened, newest first, each a link
 * to its agent on its sandbox that MainActivity opens natively (the App Link's route, `web/AgentLink.kt`). The static
 * ones, New agent and Dictate to a new agent, are `shortcuts.xml`'s. The same conversations stand in Android's share
 * sheet, as places to send a picture or a link straight to (`shortcuts.xml`'s share target): what they are shared is
 * put in their box. Pushed off the main thread: the shortcut service is another process, and a conversation's first
 * frame does not wait on it.
 */
object Shortcuts {
    private const val KEEP = 3
    private const val PREFIX = "agent:"
    // The share target's category in shortcuts.xml.
    private const val SHARED_TO = "dev.intentic.app.category.CONVERSATION"
    private const val TAG = "Shortcuts"
    private val worker = Executors.newSingleThreadExecutor()

    /** [agent]'s conversation was opened on [sandbox] (its title [title]): first among the shortcuts, the fourth gone. */
    fun opened(context: Context, agent: String, title: String, sandbox: String?) = work(context) { app ->
        val shortcut = ShortcutInfoCompat.Builder(app, idOf(agent, sandbox))
            .setShortLabel(title)
            .setLongLabel(title)
            .setIcon(IconCompat.createWithResource(app, R.drawable.shortcut_agent))
            .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse(link(agent, sandbox)), app, MainActivity::class.java))
            .setCategories(setOf(SHARED_TO))
            // The share sheet offers those it can rank over time, which it does only for ones that live long.
            .setLongLived(true)
            .setRank(0)
            .build()
        // The pushed one goes before the rest at rank 0, and the service numbers them again in that order.
        ShortcutManagerCompat.pushDynamicShortcut(app, shortcut)
        val stale = ours(app).sortedBy { it.rank }.drop(KEEP).map { it.id }
        if (stale.isNotEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(app, stale)
    }

    /** Nobody is signed in: the titles of the last account's conversations leave the launcher and the share sheet. */
    fun forget(context: Context) = work(context) { app ->
        val ours = ours(app).map { it.id }
        if (ours.isNotEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(app, ours)
    }

    private fun ours(app: Context): List<ShortcutInfoCompat> =
        ShortcutManagerCompat.getDynamicShortcuts(app).filter { it.id.startsWith(PREFIX) }

    private fun work(context: Context, job: (Context) -> Unit) {
        val app = context.applicationContext
        worker.execute {
            try {
                job(app)
            } catch (error: IllegalStateException) {
                // The service refuses past its rate limit, while the app is in the background; the next open pushes again.
                Log.w(TAG, "the shortcuts were not changed", error)
            } catch (error: IllegalArgumentException) {
                Log.w(TAG, "the shortcuts were not changed", error)
            }
        }
    }

    /** The web's own address of [agent] on [sandbox] (`/s/<sandbox>/agents/<id>`), which names the sandbox by its id. */
    internal fun link(agent: String, sandbox: String?): String {
        val base = BuildConfig.WEB_URL.trimEnd('/')
        val path = "/agents/${Uri.encode(agent)}"
        return if (sandbox == null) base + path else "$base/s/${Uri.encode(sandbox)}$path"
    }

    // A shortcut's id, all that Android hands back with a share to it: the conversation, after the sandbox it is on.
    internal fun idOf(agent: String, sandbox: String?): String = "$PREFIX${sandbox.orEmpty()}/$agent"

    /** The conversation the shortcut [id] stands for, or null when it is none's. */
    internal fun conversation(id: String?): AgentLink? {
        if (id == null || !id.startsWith(PREFIX)) return null
        val named = id.removePrefix(PREFIX)
        val agent = named.substringAfter('/')
        if (agent.isEmpty()) return null
        return AgentLink(agent, named.substringBefore('/', "").ifEmpty { null }, page = null, changes = false)
    }
}
