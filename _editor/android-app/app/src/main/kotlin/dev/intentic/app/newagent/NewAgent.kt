package dev.intentic.app.newagent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.core.content.IntentCompat
import dev.intentic.app.conversation.Composer
import dev.intentic.app.conversation.Fresh
import dev.intentic.app.core.CheckKind
import dev.intentic.app.core.ForkFiles
import dev.intentic.app.core.ForkOf
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.web.AgentLink

/**
 * What the New agent sheet is opened with (redesign area 6): words for its box, files to stage, the app they were
 * shared from, the conversation a fork is cut from, the work a [fresh] session looks at, and whether dictation starts at
 * once. Asked [apart], what the box held stays a draft of its own. One [shared] from another app may name the conversation it is for ([to]), picked in Android's own share sheet: then it opens that one's box instead.
 */
data class Ask(
    val words: String? = null,
    val files: List<Uri> = emptyList(),
    val from: String? = null,
    val fork: ForkOf? = null,
    val fresh: Fresh? = null,
    val apart: Boolean = false,
    val dictate: Boolean = false,
    val shared: Boolean = false,
    val to: AgentLink? = null,
)

/**
 * What the New agent sheet or a share hands to an agent's conversation on its way to opening, put in its box by the
 * screen once it is made ([collect]). In memory: what is handed over is this app's own copies of files and its uploads,
 * and the screen opens at once. One at a time, so what a screen never opened for is not kept for another day.
 */
object HandOver {
    private var waiting: Pair<String, (Composer) -> Unit>? = null

    fun leave(agent: String, put: (Composer) -> Unit) {
        waiting = agent to put
    }

    fun collect(agent: String, composer: Composer) {
        val (to, put) = waiting ?: return
        if (to != agent) return
        waiting = null
        put(composer)
    }
}

/**
 * The ways into the New agent sheet over the board, all of them MainActivity's (singleTask, so a screen above it closes
 * as it comes forward): the board's New agent, a conversation's fork and `/clear`, the launcher's static shortcuts, and
 * another app's share (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`). There is no empty conversation screen any more: one
 * opens only for an agent that exists. Where the access is assistant only the words go into that conversation's box
 * instead, by the same intents.
 */
object NewAgent {
    /** The sheet, as the launcher's "New agent" shortcut and the app's own screens ask for it. */
    const val ACTION = "dev.intentic.app.action.NEW_AGENT"

    /** The sheet with dictation started: the launcher's "Dictate to a new agent". */
    const val ACTION_DICTATE = "dev.intentic.app.action.DICTATE_NEW_AGENT"

    private const val WORDS = "words"
    private const val FORK_OF = "forkOf"
    private const val FORK_KEEP = "forkKeep"
    private const val FORK_FILES = "forkFiles"
    private const val FRESH_OF = "freshOf"
    private const val FRESH_CHECK = "freshCheck"
    private const val FRESH_AFTER_TURN = "freshAfterTurn"
    private const val FRESH_ACTS_AS = "freshActsAs"
    private const val APART = "apart"

    /** The sheet over the board, its box holding [words] after what was kept, a fork's first message when [fork]. */
    fun intent(context: Context, words: String? = null, fork: ForkOf? = null): Intent =
        Intent(context, MainActivity::class.java).setAction(ACTION).apply {
            words?.let { putExtra(WORDS, it) }
            fork?.let { putExtras(forkOut(it)) }
        }

    /** The sheet with [words] alone in its box: the next request after another conversation's, or a [fresh] session on its work. */
    fun apart(context: Context, words: String, fresh: Fresh? = null): Intent =
        intent(context, words).putExtra(APART, true).apply {
            if (fresh == null) return@apply
            putExtra(FRESH_OF, fresh.of)
            putExtra(FRESH_CHECK, fresh.check?.name)
            putExtra(FRESH_AFTER_TURN, fresh.afterTurn)
            putExtra(FRESH_ACTS_AS, fresh.actsAs)
        }

    /** What [intent] asks of the sheet, or null when it is for something else (a link, the launcher's own start). */
    fun ask(intent: Intent, activity: Activity): Ask? =
        when (intent.action) {
            ACTION -> Ask(words = intent.getStringExtra(WORDS), fork = forkIn(intent.extras), fresh = freshIn(intent), apart = intent.getBooleanExtra(APART, false))
            ACTION_DICTATE -> Ask(dictate = true)
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> Ask(
                words = sharedWords(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(), intent.getStringExtra(Intent.EXTRA_SUBJECT)),
                files = sharedFiles(intent),
                from = sharedFrom(activity),
                shared = true,
                to = Shortcuts.conversation(intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID)),
            )
            else -> null
        }

    // EXTRA_STREAM (one, or a list for SEND_MULTIPLE) and the clip's items: a sender may fill either.
    private fun sharedFiles(intent: Intent): List<Uri> {
        val listed = buildList {
            if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(::addAll)
            } else {
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(::add)
            }
            intent.clipData?.let { clip -> (0 until clip.itemCount).mapNotNullTo(this) { clip.getItemAt(it).uri } }
        }
        return listed.distinct()
    }

    // The app a share came from, by name, for the staged file's line ("Shared from Chrome"); null when Android does
    // not say which app it was or this app may not see it.
    private fun sharedFrom(activity: Activity): String? {
        val source = activity.referrer?.takeIf { it.scheme == "android-app" }?.host ?: return null
        if (source == activity.packageName) return null
        val pm = activity.packageManager
        return try {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getApplicationInfo(source, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                pm.getApplicationInfo(source, 0)
            }
            pm.getApplicationLabel(info).toString().takeIf { it.isNotBlank() }
        } catch (_: PackageManager.NameNotFoundException) {
            null
        }
    }

    private fun freshIn(intent: Intent): Fresh? {
        val of = intent.getStringExtra(FRESH_OF) ?: return null
        val check = CheckKind.entries.firstOrNull { it.name == intent.getStringExtra(FRESH_CHECK) }
        return Fresh(of, check, intent.getBooleanExtra(FRESH_AFTER_TURN, false), intent.getStringExtra(FRESH_ACTS_AS))
    }

    internal fun forkOut(fork: ForkOf): Bundle = Bundle().apply {
        putString(FORK_OF, fork.conversationId)
        putLong(FORK_KEEP, fork.keep.toLong())
        putString(FORK_FILES, fork.files.name)
    }

    internal fun forkIn(from: Bundle?): ForkOf? {
        val of = from?.getString(FORK_OF) ?: return null
        val files = ForkFiles.entries.firstOrNull { it.name == from.getString(FORK_FILES) } ?: ForkFiles.Now
        return ForkOf(of, from.getLong(FORK_KEEP).toUInt(), files)
    }
}

/**
 * The words a share puts in the box: its text, with the subject over it when the text is a lone link the subject does
 * not already name (a browser shares a page as its address, with its title as the subject); the subject alone when
 * there is no text.
 */
fun sharedWords(text: String?, subject: String?): String? {
    val body = text?.trim().orEmpty()
    val title = subject?.trim().orEmpty()
    return when {
        body.isEmpty() -> title.ifEmpty { null }
        title.isNotEmpty() && lonelyLink(body) && !body.contains(title) -> "$title\n$body"
        else -> body
    }
}

private fun lonelyLink(text: String): Boolean =
    text.none(Char::isWhitespace) && (text.startsWith("https://", ignoreCase = true) || text.startsWith("http://", ignoreCase = true))
