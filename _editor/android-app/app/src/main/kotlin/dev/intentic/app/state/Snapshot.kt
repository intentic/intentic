package dev.intentic.app.state

import dev.intentic.app.core.BarCounts
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.DraftCard
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventDraftsInner
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.core.SandboxAccess
import dev.intentic.app.core.SandboxAccessAssistantInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SandboxWaiting
import dev.intentic.app.core.SessionState

/**
 * What the core last said about each part of the app's state. Every state event carries the whole of its part, so
 * applying one is a replacement, never a merge. Boards and links are kept per sandbox: the core says a sandbox's board
 * just before the Sandboxes event that makes it the open one.
 */
data class Snapshot(
    /** Null until the core's first word, which it sends within milliseconds of starting. */
    val session: SessionState? = null,
    val sandboxes: List<SandboxRow> = emptyList(),
    val open: String? = null,
    val boards: Map<String, List<BoardCard>> = emptyMap(),
    val links: Map<String, LinkState> = emptyMap(),
    /** Why the core is not running, when it did not start. */
    val failure: String? = null,
    // Redesign area 3 (shell): the bottom bar's counts per sandbox, and what waits in the sandboxes not open.
    val counts: Map<String, BarCounts> = emptyMap(),
    val waiting: List<SandboxWaiting> = emptyList(),
    /** The core has said this account's sandboxes, which it does a moment after who is signed in. */
    val listed: Boolean = false,
    /** It could not read them and had none kept: that there are none here says nothing. */
    val unread: Boolean = false,
    /** What each sandbox's accounts have left, by provider. */
    val usages: Map<String, List<ProviderUsage>> = emptyMap(),
    /** The words written and not sent in each sandbox. */
    val drafts: Map<String, EventDraftsInner> = emptyMap(),
) {
    val openSandbox: SandboxRow? get() = sandboxes.firstOrNull { it.id == open }

    /** The conversation the open sandbox comes down to for somebody whose access there is their assistant only. */
    val assistant: SandboxAccessAssistantInner? get() = assistantOf(openSandbox)

    /**
     * Someone is signed in and the sandbox to open is known, or known to be none: which shell to show can be told. A
     * setup left unfinished does not open by itself; any other sandbox listed is about to.
     */
    val settled: Boolean get() = session is SessionState.SignedIn && listed && (open != null || sandboxes.all(SandboxRow::unfinished))

    /** Which shell the open sandbox gets. */
    val face: Face
        get() = when {
            assistant != null -> Face.ASSISTANT
            // Only a guest can have their assistant and nothing else, so only a guest waits for the sandbox to say.
            openSandbox?.let { it.access == null && it.role == GUEST } == true -> Face.UNKNOWN
            else -> Face.WHOLE
        }

    /** The open sandbox's cards, or null before the core has said any. */
    val board: List<BoardCard>? get() = open?.let(boards::get)

    val link: LinkState? get() = open?.let(links::get)

    /** The open sandbox's bar counts, or null before the core has said them. */
    val barCounts: BarCounts? get() = open?.let(counts::get)

    /** The open sandbox's words for landing and for the agents themselves; git's until it has said how it runs. */
    val words: Vocabulary get() = Vocabulary.of(handsOff = barCounts?.handsOff == true)

    /** What the open sandbox's accounts have left; empty before it has said, or where the reader may not see them. */
    val usage: List<ProviderUsage> get() = open?.let(usages::get).orEmpty()

    /** New conversations' unsent words in the open sandbox, each kept as a draft of its own, newest first. */
    val fresh: List<DraftCard> get() = open?.let(drafts::get)?.fresh.orEmpty()

    /** The unsent words of the open sandbox's agents. */
    val unsent: List<DraftCard> get() = open?.let(drafts::get)?.agents.orEmpty()

    fun with(event: Event): Snapshot =
        when (event) {
            // Signing out forgets every account's state, so nothing of one account is shown to the next.
            is Event.Session ->
                if (event.content.state is SessionState.SignedOut) Snapshot(session = event.content.state)
                // What was listed while nobody was signed in is no account's: that there is nothing.
                else copy(session = event.content.state, listed = listed && (session is SessionState.SignedIn || sandboxes.isNotEmpty()))
            is Event.Sandboxes -> copy(sandboxes = event.content.sandboxes, open = event.content.open, listed = true, unread = event.content.unread == true)
            is Event.Board -> copy(boards = boards + (event.content.sandbox to event.content.cards))
            is Event.Link -> copy(links = links + (event.content.sandbox to event.content.state))
            is Event.Counts -> copy(counts = counts + (event.content.sandbox to event.content.counts))
            is Event.Waiting -> copy(waiting = event.content.sandboxes)
            is Event.Usage -> copy(usages = usages + (event.content.sandbox to event.content.providers))
            is Event.Drafts -> copy(drafts = drafts + (event.content.sandbox to event.content))
            // Replies and conversation rows are not state: Calls and the conversation screen take those.
            else -> this
        }

    companion object {
        private const val GUEST = "guest"

        fun assistantOf(sandbox: SandboxRow?): SandboxAccessAssistantInner? = (sandbox?.access as? SandboxAccess.Assistant)?.content
    }
}

/** What the app looks like on a sandbox, by what the person may do there. */
enum class Face {
    /** The board, the web tabs and More (`shell/Shell.kt`). */
    WHOLE,

    /** The one conversation with their assistant (`shell/AssistantShell.kt`). */
    ASSISTANT,

    /** Either, once the sandbox has said which: the first time it is opened, before it answers. */
    UNKNOWN,
}
