package dev.intentic.app.shell

import dev.intentic.app.board.PagePress
import dev.intentic.app.state.AppState
import dev.intentic.app.web.Told
import dev.intentic.app.web.WebHost
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * What the page last said of its own frame around a sandbox (`NativeShell`, nativeApp.ts): what only it works out there,
 * for the app's frame to say alike. It words every line and answers every press by its id, so the app holds no rule of
 * any: how the [workspace], [run] and [connections] tiles stand, what the sandbox [needs] (null until read), who is
 * [here], what is heard or seen of the reader's computers ([sensing]), the page of the phone they carry for somebody else
 * ([phones]), a first run's checklist ([start]), which other sandboxes sleep and which of those nothing can start now
 * ([asleep], [away]), and whether an alert [rings].
 */
@Serializable
data class PageShell(
    val workspace: Tile? = null,
    val run: Tile? = null,
    val connections: Tile? = null,
    val needs: List<Need>? = null,
    val here: List<Person> = emptyList(),
    val sensing: Sensing? = null,
    val phones: String? = null,
    val start: Start? = null,
    val asleep: Set<String> = emptySet(),
    val away: Set<String> = emptySet(),
    val rings: Boolean = true,
) {
    /** A tile's badge (`NativeTile`): how many, or a [glyph] for what has no size, drawn on its tone's plate unless it is [bare]. */
    @Serializable
    data class Tile(val count: Int = 0, val glyph: Section.Glyph? = null, val bare: Boolean = false, val tone: String? = null, val turns: Boolean = false, val says: String? = null)

    /** One thing the sandbox needs, or that is only worth knowing (`NativeNeed`), and the press that answers it from here. */
    @Serializable
    data class Need(
        val glyph: Section.Glyph,
        val tone: String? = null,
        val says: String,
        val path: String,
        val owed: Boolean = false,
        val press: PagePress? = null,
        val pressSays: String? = null,
        val busy: Boolean = false,
        val failure: String? = null,
    )

    /** Somebody else here now (`NativePerson`), their face drawn from their initials. */
    @Serializable
    data class Person(val name: String, val initials: String, val hue: Float, val says: String, val idle: Boolean = false)

    /** The sandbox hears or sees one of the reader's computers now (`NativeSensing`). */
    @Serializable
    data class Sensing(val title: String, val what: String, val press: PagePress? = null, val busy: Boolean = false, val failure: String? = null)

    /** A first run's checklist (`NativeStart`): its page, how far it is, and the [press] that brings it back first where it was put away. */
    @Serializable
    data class Start(val label: String, val says: String? = null, val path: String, val press: String? = null)
}

/** Each sandbox's; an older page says none, and then the app says what it knows itself. */
object PageShells : Told<PageShell>("shell", PageShell()) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    /** What the page says of the open sandbox now; null until it has said it, or while it stands on another. */
    val now: PageShell? get() = AppState.snapshot.open?.takeIf { it == spoken }?.let(::of)

    /** The page of the phone the reader carries for somebody else, while there is one. */
    val phones: String? get() = AppState.snapshot.open?.let(::of)?.phones

    override fun kept(told: PageShell): PageShell = PageShell(rings = told.rings, phones = told.phones)

    override fun written(told: PageShell): String = json.encodeToString(told)

    override fun read(text: String): PageShell =
        try {
            of(json.parseToJsonElement(text))
        } catch (error: IllegalArgumentException) {
            PageShell()
        }

    /** The page ships ahead of the app: one this reader cannot follow says nothing. */
    fun of(told: JsonElement): PageShell =
        try {
            json.decodeFromJsonElement<PageShell>(told)
        } catch (error: IllegalArgumentException) {
            PageShell()
        }

    /** Whether an alert rings here: as the reader set it, but not beside an older page that is [up] and rings itself. */
    fun rings(up: Boolean): Boolean = if (up && spoken == null) false else AppState.snapshot.open?.let(::of)?.rings != false

    /** Runs a press the page named, by its id; what came of it is told as any change is. */
    fun press(id: String) = WebHost.pressShell(id)
}
