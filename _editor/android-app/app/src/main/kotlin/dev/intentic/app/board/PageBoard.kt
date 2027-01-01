package dev.intentic.app.board

import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CheckKind
import dev.intentic.app.shell.Section
import dev.intentic.app.web.Told
import dev.intentic.app.web.WebHost
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull

/** The drawing at a card's or a line's head (`NativeMark`): an icon's paths, in the tone's ink. */
@Serializable
data class PageMark(val glyph: Section.Glyph? = null, val tone: String? = null, val spin: Boolean = false)

/**
 * A press on a card or a line of it (`NativePress`): [main] the one it is for, [opens] one that leads to its page, or to
 * [path] where that is another; [asks] what the app asks before it.
 */
@Serializable
data class PagePress(
    val id: String,
    val label: String,
    val main: Boolean = false,
    val danger: Boolean = false,
    val opens: Boolean = false,
    val path: String? = null,
    val asks: Asks? = null,
) {
    @Serializable
    data class Asks(val title: String, val words: String)
}

/** One of the things a card lists (`NativeCardRow`): [short] is drawn in place of its title, which a screen reader is told. */
@Serializable
data class PageRow(
    val id: String,
    val title: String,
    val short: Short? = null,
    val mark: PageMark? = null,
    val says: String? = null,
    val note: String? = null,
    val end: String? = null,
    val path: String? = null,
    val presses: List<PagePress> = emptyList(),
    val busy: Boolean = false,
    val failure: String? = null,
) {
    /** What it is about, and what about it. */
    @Serializable
    data class Short(val subject: String, val detail: String? = null)
}

/**
 * A card of the board that is no agent's (`NativeCard`, nativeApp.ts): what the web's board draws beside them. The page
 * words it, orders it and answers its presses by their ids (`nativeCards.ts`); the app draws what it is told and holds no
 * rule of any of them, so a kind it has never heard of is drawn like the rest. [loud] when [end] says that it waits on the
 * reader, or that it failed: the tone its lit tag wears.
 */
@Serializable
data class PageCard(
    val id: String,
    val lane: String,
    val at: String = OVER,
    val pile: String? = null,
    val mark: PageMark = PageMark(),
    val title: String,
    val end: String? = null,
    val loud: String? = null,
    val says: String? = null,
    val note: String? = null,
    val rows: List<PageRow> = emptyList(),
    val rest: Int? = null,
    val beyond: Int = 0,
    val presses: List<PagePress> = emptyList(),
    val path: String? = null,
    val busy: Boolean = false,
    val failure: String? = null,
) {
    /** The lane it stands in; null for one this app has none of, and then it is not drawn. */
    val on: BoardLane?
        get() = when (lane) {
            "attention" -> BoardLane.Attention
            "active" -> BoardLane.Active
            "finished" -> BoardLane.Finished
            else -> null
        }

    companion object {
        /** Over the lane's agents, under them, or with what goes by itself. */
        const val OVER = "over"
        const val UNDER = "under"
        const val NEXT = "next"
    }
}

/**
 * What the web's card of an agent says that this app does not read of one itself (`NativeFace`, `agentFace.ts`), drawn on its
 * card here: the name it goes by where that is not its title; whose it is, what it runs on and where ([facts]); what vouches
 * for its work ([marks]); lines and presses of its own; the word for its corner when one it started has ended ([news]); what
 * its [tray] holds beside agents; and how it reads as a row of another's ([rides]). [past] when how its last turn ended is
 * behind it, and [path] the page it opens on where the app's own conversation cannot show it.
 */
@Serializable
data class PageFace(
    val agent: String,
    val title: String? = null,
    val facts: String? = null,
    val marks: List<Mark> = emptyList(),
    val rows: List<PageRow> = emptyList(),
    val presses: List<PagePress> = emptyList(),
    val news: String? = null,
    val tray: List<PageRow> = emptyList(),
    val rides: Rides? = null,
    val past: Boolean = false,
    val path: String? = null,
    val busy: Boolean = false,
    val failure: String? = null,
) {
    /** A mark in the card's corner, the count beside it, and what both mean in words. */
    @Serializable
    data class Mark(val glyph: Section.Glyph? = null, val tone: String? = null, val spin: Boolean = false, val count: String? = null, val says: String = "")

    @Serializable
    data class Rides(val says: String? = null, val end: String? = null, val news: Boolean = false)

    /** What its lines and presses are pressed under (`faceOf`, nativeCardPresses.ts). */
    val card: String get() = "$CARD$agent"

    companion object {
        const val CARD = "agent:"
    }
}

/** Somebody else who holds a card, by the name the choice of their cards wears (`NativeOwner`). */
@Serializable
data class PageOwner(val email: String, val label: String)

/** A task a first run can press, whose words go in a new agent's box (`NativeStarter`). */
@Serializable
data class PageStarter(val label: String, val prompt: String)

/**
 * A row of an agent's menu the app does not draw itself (`NativeMenuRow`, `nativeMenu.ts`): [path] the page it is finished
 * on, [ask] words for a new agent, begun on this one's work where it is [fresh], else done by the page out of sight, and
 * [done] is what is said once it is pressed.
 */
@Serializable
data class PageMenuRow(
    val id: String,
    val label: String,
    val hint: String? = null,
    val mark: PageMark? = null,
    val checked: Boolean = false,
    val path: String? = null,
    val ask: String? = null,
    val fresh: PageFresh? = null,
    val done: String? = null,
) {
    companion object {
        /** What the rows of an open menu are pressed under (`menuOf`, nativeCardPresses.ts). */
        const val CARD = "menu:"

        /** A land the card's own word does not offer, which the app does itself and asks first. */
        const val LAND = "land"
    }
}

/** What a new session on an agent's work is for (`FreshKind`): a check of it, once its turn ends where that still goes, or the reader's own ask. */
@Serializable
data class PageFresh(val kind: Kind, val afterTurn: Boolean = false, val actsAs: String? = null) {
    @Serializable
    enum class Kind(val check: CheckKind?) {
        @SerialName("review") REVIEW(CheckKind.Review),
        @SerialName("test") TEST(CheckKind.Test),
        @SerialName("ask") ASK(null),
    }
}

/**
 * What the page last said a sandbox's board holds beside its agents: its [cards] in the order they are drawn, how many the
 * Agents tile counts for them, and the conversations a card stands for, which take none of their own; and what the cards of
 * the agents say beyond the app's own, by agent. [starters] are the tasks a first run can press, and [owners] who else holds a
 * card there.
 */
@Serializable
data class PageBoard(
    val cards: List<PageCard> = emptyList(),
    val count: Int = 0,
    val stands: Set<String> = emptySet(),
    val faces: Map<String, PageFace> = emptyMap(),
    val starters: List<PageStarter> = emptyList(),
    val owners: List<PageOwner> = emptyList(),
)

/**
 * Each sandbox's. Out of sight of a sandbox its cards stay as they were last told; the agents they stand for do not go on
 * being left out, as one of those may be asking something by now.
 */
object PageBoards : Told<PageBoard>("board", PageBoard()) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    // A press on its way: held until the page is up on the sandbox whose card it is, then until it has answered.
    private class Pressed(val sandbox: String, val card: String, val press: String, val row: String?) {
        var sent = false
    }

    private val owed = ArrayList<Pressed>()

    /** The earlier chats the page found for the words the board last asked it for, which no card stands for ([Earlier.card] null for none). */
    var earlier: Earlier? = null
        private set

    data class Earlier(val sandbox: String, val query: String, val card: PageCard?)

    fun found(sandbox: String, query: String, card: PageCard?) {
        earlier = Earlier(sandbox, query, card)
        tell()
    }

    override fun kept(told: PageBoard): PageBoard = told.copy(
        stands = emptySet(),
        cards = told.cards.map { card -> card.copy(busy = false, failure = null, rows = still(card.rows)) },
        faces = told.faces.mapValues { (_, face) -> face.copy(busy = false, failure = null, rows = still(face.rows), tray = still(face.tray)) },
    )

    private fun still(rows: List<PageRow>) = rows.map { it.copy(busy = false, failure = null) }

    override fun written(told: PageBoard): String = json.encodeToString(told)

    override fun read(text: String): PageBoard =
        try {
            of(json.parseToJsonElement(text))
        } catch (error: IllegalArgumentException) {
            PageBoard()
        }

    /** The page ships ahead of the app: a card or a face this reader cannot follow is left out, and the rest are drawn. */
    fun of(told: JsonElement): PageBoard {
        val board = told as? JsonObject ?: return PageBoard()
        val stands = (board["stands"] as? JsonArray).orEmpty().mapNotNullTo(LinkedHashSet()) { (it as? JsonPrimitive)?.contentOrNull }
        // A list as the page says them, a map as this app keeps them.
        val faces = when (val said = board["faces"]) {
            is JsonObject -> said.values.toList()
            is JsonArray -> said
            else -> emptyList()
        }
        return PageBoard(
            cards = readable<PageCard>((board["cards"] as? JsonArray).orEmpty()),
            count = (board["count"] as? JsonPrimitive)?.intOrNull ?: 0,
            stands = stands,
            faces = readable<PageFace>(faces).associateBy(PageFace::agent),
            starters = readable<PageStarter>((board["starters"] as? JsonArray).orEmpty()),
            owners = readable<PageOwner>((board["owners"] as? JsonArray).orEmpty()),
        )
    }

    /** One card alone, as the page tells it; null for one this reader cannot follow. */
    fun card(told: JsonElement?): PageCard? = told?.let { readable<PageCard>(listOf(it)) }?.firstOrNull()

    /** The rows a page answered an open menu with, as `evaluateJavascript` hands them over; none for anything else. */
    fun menu(answer: String?): List<PageMenuRow> =
        try {
            readable<PageMenuRow>((answer?.let(json::parseToJsonElement) as? JsonArray).orEmpty())
        } catch (error: IllegalArgumentException) {
            emptyList()
        }

    private inline fun <reified T> readable(told: List<JsonElement>): List<T> = told.mapNotNull { one ->
        try {
            json.decodeFromJsonElement<T>(one)
        } catch (error: IllegalArgumentException) {
            null
        }
    }

    /** Whether [card]'s press, or [row]'s of it, is on its way to the page. */
    fun waits(sandbox: String, card: String, row: String?): Boolean = owed.any { it.sandbox == sandbox && it.card == card && it.row == row }

    /** Runs a press on the page, now or as soon as it stands on [sandbox]; what came of it is told as any change is. */
    fun press(sandbox: String, card: String, press: String, row: String? = null) {
        if (waits(sandbox, card, row)) return
        owed += Pressed(sandbox, card, press, row)
        tell()
        go()
    }

    /** The page spoke: what waited for it goes. */
    fun go() {
        if (!WebHost.isUp) return
        for (one in owed.filter { it.sandbox == spoken && !it.sent }) {
            one.sent = true
            // What it came to is told as the card is, so all this ends is the wait.
            WebHost.pressCard(one.card, one.press, one.row) { if (owed.remove(one)) tell() }
        }
    }

    override fun forget() {
        owed.clear()
        earlier = null
        super.forget()
    }

    /** The page went, with whatever was asked of it: the cards take presses again. */
    fun lost() {
        if (owed.isEmpty()) return
        owed.clear()
        tell()
    }
}
