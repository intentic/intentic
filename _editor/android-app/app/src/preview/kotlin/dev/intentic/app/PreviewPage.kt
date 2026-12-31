package dev.intentic.app

import android.content.Context
import android.content.Intent
import dev.intentic.app.board.PageBoard
import dev.intentic.app.board.PageBoards
import dev.intentic.app.board.PageCard
import dev.intentic.app.board.PageFresh
import dev.intentic.app.board.PageMark
import dev.intentic.app.board.PageMenuRow
import dev.intentic.app.board.PageRow
import dev.intentic.app.board.PageStarter
import dev.intentic.app.shell.Section
import dev.intentic.app.web.WebHost
import kotlinx.serialization.json.Json

/**
 * Debug builds only. What the web page says of [PreviewBoard]'s sandbox, as no page is behind a preview: the board's cards that
 * are no agent's, and the web's words on the fixture's own agents (`assets/page.json`, told by the web editor's demo and cut
 * short). `--es page none` says nothing, as before a page has spoken; `--es page first` is a sandbox nobody has given work
 * yet, with `--es cards none`.
 */
object PreviewPage {
    fun say(context: Context, intent: Intent, sandbox: String) {
        val told = context.assets.open("page.json").use { PageBoards.read(it.readBytes().decodeToString()) }
        PageBoards.heard(
            sandbox,
            when (intent.getStringExtra("page") ?: if (intent.getStringExtra("cards") == null) "whole" else "none") {
                "none" -> PageBoard()
                "first" -> PageBoard(starters = STARTERS)
                else -> told
            },
        )
        WebHost.standIn = { call, about -> if (call == "menu") menuOf(about) else null.also { search(sandbox, about) } }
    }

    /** What the page answers an agent's menu with, for a screen that needs nothing else of it. */
    fun menuOf(agent: String): String = Json.encodeToString(menu(agent))

    // The earlier chats the page would find for [query].
    private fun search(sandbox: String, query: String) {
        val found = EARLIER.filter { it.title.contains(query, ignoreCase = true) || it.note.orEmpty().contains(query, ignoreCase = true) }
        PageBoards.found(
            sandbox,
            query,
            if (found.isEmpty()) null else PageCard("earlier", "finished", PageCard.UNDER, title = "In earlier chats", rows = found, rest = 5),
        )
    }

    private val STARTERS = listOf(
        PageStarter("Explain this codebase", "Explain this codebase: what it does and how it is laid out."),
        PageStarter("Find something to improve", "Suggest three small, safe improvements."),
    )

    private val EARLIER = listOf(
        PageRow("one", "Checkout copy for the spring sale", end = "3w", note = "The checkout button says Pay now on every plan.", path = "/agents/one?view=whole"),
        PageRow("two", "Compare payment providers", end = "2mo", note = "Stripe's checkout covers annual plans.", path = "/agents/two?view=whole"),
    )

    // The rows the web's menu of an agent has beyond the app's own (`nativeMenu.ts`).
    private fun menu(agent: String) = listOf(
        PageMenuRow("followUp", "Follow up in a new chat", mark = PageMark(Section.Glyph("M4 12h16 M14 6l6 6-6 6")), ask = "Follow up on $agent: "),
        PageMenuRow("startFresh:review", "Code review", mark = PageMark(Section.Glyph("M3 6l2 2 4-4 M3 16l2 2 4-4 M13 7h8 M13 17h8")), ask = "/code-review ", fresh = PageFresh(PageFresh.Kind.REVIEW)),
        PageMenuRow("share", "Share", mark = PageMark(Section.Glyph("M8.5 10.5l8-4 M8.5 13.5l8 4 M9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z M22 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z M22 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z")), path = "/agents/$agent?view=whole&act=share"),
        PageMenuRow("tellWhenDone", "Tell me when it's done", mark = PageMark(Section.Glyph("M12 2v2 M4 17l2-4v-3a6 6 0 0 1 12 0v3l2 4Z M10 21h4")), checked = true),
        PageMenuRow("settings", "Conversation settings", mark = PageMark(Section.Glyph("M4 7h10 M18 7h2 M4 17h2 M10 17h10 M14 5v4 M8 15v4")), path = "/agents/$agent?view=whole&act=settings"),
    )
}
