package dev.intentic.app

import android.content.Context
import dev.intentic.app.board.PagePress
import dev.intentic.app.call.OnCall
import dev.intentic.app.core.AlertRow
import dev.intentic.app.core.AlertStands
import dev.intentic.app.shell.PageShell
import dev.intentic.app.shell.PageShells
import dev.intentic.app.shell.Section
import dev.intentic.app.shell.Sections

/** Debug builds only: what stands over every screen, said as the core and the page would (`shell/Overhead.kt`). */
internal object PreviewFrame {
    private const val MINUTE = 60_000.0

    /** `--es alert open` (or `late`, `failed`, `missed`): what an agent raised, as its strip says it. */
    fun alerts(which: String?): List<AlertRow> {
        val now = System.currentTimeMillis().toDouble()
        fun row(stands: AlertStands, says: String?, left: Double) =
            AlertRow(id = "alr_$stands", stands = stands, title = "Ada Lovelace", says = says, agent = "q1", raisedAt = now - 5 * MINUTE, expiresAt = now + left)
        val quote = "Is there an editor where the agents keep going while I am on the train?"
        return when (which) {
            "open" -> listOf(row(AlertStands.Open, quote, 14 * MINUTE))
            "late" -> listOf(row(AlertStands.Open, quote, 0.9 * MINUTE))
            "failed" -> listOf(row(AlertStands.Failed, "The post was removed before your reply", 0.0))
            "missed" -> List(3) { row(AlertStands.Missed, quote, 0.0).copy(id = "alr_missed$it") }
            else -> emptyList()
        }
    }

    /**
     * `--es page busy`: what the page says of its frame with something at each of its places (`shell/PageShell.kt`), as
     * [sandbox]'s; `failed` the same with what was pressed refused, `calm` a page with nothing to say. [asleep] and [away]
     * are the other sandboxes on the reader's own computers. Left out, no page has spoken, as with an older one.
     */
    fun page(which: String?, sandbox: String, asleep: String, away: String) {
        if (which == null) return
        val failed = which == "failed"
        PageShells.heard(sandbox, if (which == "calm") PageShell(needs = emptyList()) else PageShell(
            workspace = PageShell.Tile(glyph = UPLOAD, turns = true, says = "2 to push · Landing"),
            run = PageShell.Tile(count = 1, tone = "danger", says = "1 failed"),
            connections = PageShell.Tile(count = 2, tone = "warning", says = "2 to sign in again"),
            needs = listOf(
                PageShell.Need(MARK, "warning", "3.1 GB free (4%); 12 GB in build output", "/sandbox#storage", owed = true, press = PagePress("clean", "Clean up"),
                    failure = if (failed) "The sandbox did not answer" else null),
                PageShell.Need(AGAIN, "warning", "Rebuild needed for 2 changes to the environment", "/sandbox/environment", owed = true, press = PagePress("rebuild", "Rebuild"),
                    pressSays = "Restarts the sandbox. 3 agents are working.", busy = !failed),
                PageShell.Need(MARK, "warning", "website-build has been away for 3 days", "/devices", owed = true),
                PageShell.Need(ABOVE, says = "New sandbox version available", path = "/sandbox"),
            ),
            here = listOf(
                PageShell.Person("Mia Holt", "MH", 210f, "Reading src/pricing/annual.ts"),
                PageShell.Person("Tomasz Wiśniewski", "TW", 28f, "Away", idle = true),
            ),
            sensing = PageShell.Sensing("marta", "Listening to its microphone", PagePress("sensing", "Stop"), failure = if (failed) "marta did not answer" else null),
            phones = "/ext/phones",
            start = PageShell.Start("Getting started", "3 of 6", "/cards/getting-started"),
            asleep = setOf(asleep),
            away = setOf(away),
        ))
        Sections.heard(sandbox, if (which == "calm") emptyList() else listOf(
            Section("/ext/automations", "Automations", AGAIN),
            Section("/ext/library", "Library", UPLOAD, count = 3, tone = "warning", says = "3 to review"),
        ))
    }

    /** `--es call voice` (or `video`): a call the page is in (`call/OnCall.kt`), with Anna. */
    fun call(context: Context, kind: String?) {
        if (kind == null) OnCall.over() else OnCall.began(context, "Anna Nowak", video = kind == "video")
    }

    private val UPLOAD = Section.Glyph("M5 18a4 4 0 0 1 0-8 7 7 0 0 1 12-2 5 5 0 0 1 0 10 M12 22V12 M8 16l4-4 4 4")
    private val ABOVE = Section.Glyph("M12 20V4 M6 10l6-6 6 6")
    private val AGAIN = Section.Glyph("M20 8 15 3H9L3 9v6l6 6h6l6-6 M20 3v5h-5")
    private val MARK = Section.Glyph(solid = "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z M10.5 6v6h3V6Z M10.5 15v3h3v-3Z")
}
