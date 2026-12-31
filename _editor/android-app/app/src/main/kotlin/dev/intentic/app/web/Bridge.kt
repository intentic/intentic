package dev.intentic.app.web

import android.content.Context
import android.content.Intent
import android.util.Log
import dev.intentic.app.board.PageBoard
import dev.intentic.app.board.PageBoards
import dev.intentic.app.board.PageCard
import dev.intentic.app.call.OnCall
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSandboxInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.shell.PageShell
import dev.intentic.app.shell.PageShells
import dev.intentic.app.shell.Section
import dev.intentic.app.shell.Sections
import dev.intentic.app.shell.SignOut
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Looks
import dev.intentic.app.ui.MainActivity
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** What the page tells the app, as `nativeApp.ts`'s NativeMessage, read off the JSON `intenticNative.postMessage` sends. */
sealed interface PageMessage {
    /** A screen the app draws: a conversation, the board, the menu, sign-in. */
    data class Open(val path: String) : PageMessage

    data object SignOut : PageMessage

    data class SetLook(val look: String) : PageMessage

    /** The page moved; [later] while its first screen is still to be drawn, which [Drawn] says. */
    data class Routed(val path: String, val title: String, val canGoBack: Boolean, val later: Boolean = false) : PageMessage {
        /**
         * Whether the page has a step of its own behind this route. None behind the one the app sent it to ([landed]),
         * whatever it says. (2026-12-25) The live page, older than this app, tells there of the entry before the app's,
         * which its own `back()` then refuses.
         */
        fun hasStep(landed: Boolean) = canGoBack && !landed
    }

    data object Drawn : PageMessage

    /** Words a page offered for a conversation's composer: the conversation opens with them in its draft, unsent. */
    data class Compose(val conversationId: String, val text: String) : PageMessage

    /** Words a page offered for a new agent (Files' "Ask an agent about this"): the New agent sheet opens with them in its box. */
    data class Ask(val text: String) : PageMessage

    /** A way back pressed on the page where it has no step of its own left. */
    data object Back : PageMessage

    /** The page's head, for the bar the app draws over it: its name, or a whole bar of the page's [own] instead. */
    data class Head(val title: String, val own: Boolean) : PageMessage

    /** Paste pressed on the page, whose WebView never lets it read the clipboard: into the field with the focus. */
    data object Paste : PageMessage

    /** A link the page hands on, for the phone's share sheet, which a WebView cannot open: [title] is what it is of. */
    data class Share(val url: String, val title: String) : PageMessage

    /** Whether this phone shows the app's notifications, pressed on the page (PhoneSettings.kt). */
    data object Notifications : PageMessage

    /** The language picked on the page, for the app's screens and its pages alike. */
    data class SetLanguage(val language: String) : PageMessage

    /** The places views add to [sandbox], the whole list each time, with what waits in each now. */
    data class Places(val sandbox: String, val sections: List<Section>) : PageMessage

    /** What the board on [sandbox] holds beside its agents, the whole of it each time (`NativeBoardFeed.vue`). */
    data class Board(val sandbox: String, val board: PageBoard) : PageMessage

    /** The earlier chats on [sandbox] that hold the words the board's search asked for, as one card; null for none (`nativeEarlier.ts`). */
    data class Earlier(val sandbox: String, val query: String, val card: PageCard?) : PageMessage
    /** What the page's own frame says around [sandbox], the whole of it each time (`NativeShellFeed.vue`). */
    data class Shell(val sandbox: String, val shell: PageShell) : PageMessage

    /** The page is in a call with [name], or it became a video one, or stopped being it (`nativeCall.ts`). */
    data class Call(val name: String, val video: Boolean) : PageMessage

    data object CallEnded : PageMessage

    /** The app's own script reading a `blob:` download back (Downloads.kt), not the page's contract. */
    data class Download(val name: String, val mime: String, val data: String) : PageMessage

    companion object {
        /** Null for anything else: the page ships ahead of app builds, so a message this app does not know is not an error. */
        fun of(json: String): PageMessage? {
            val message = try {
                Json.parseToJsonElement(json).jsonObject
            } catch (error: IllegalArgumentException) {
                return null
            }
            fun text(key: String) = (message[key] as? JsonPrimitive)?.contentOrNull
            return when (text("kind")) {
                "open" -> text("path")?.let(::Open)
                "signOut" -> SignOut
                "setLook" -> text("look")?.let(::SetLook)
                "routed" -> Routed(text("path").orEmpty(), text("title").orEmpty(), message.flag("canGoBack"), message.flag("later"))
                "drawn" -> Drawn
                "compose" -> text("conversationId")?.let { Compose(it, text("text").orEmpty()) }
                "ask" -> text("text")?.let(::Ask)
                "back" -> Back
                "paste" -> Paste
                "share" -> text("url")?.let { Share(it, text("title").orEmpty()) }
                "notifications" -> Notifications
                "setLanguage" -> text("language")?.let(::SetLanguage)
                "head" -> Head(text("title").orEmpty(), message.flag("own"))
                "sections" -> text("sandbox")?.let { Places(it, Sections.read(message["sections"].toString())) }
                "board" -> text("sandbox")?.let { Board(it, PageBoards.of(message)) }
                "earlier" -> text("sandbox")?.let { Earlier(it, text("query").orEmpty(), PageBoards.card(message["card"])) }
                "shell" -> text("sandbox")?.let { on -> message["shell"]?.let { Shell(on, PageShells.of(it)) } }
                "call" -> Call(text("name").orEmpty(), message.flag("video"))
                "callEnded" -> CallEnded
                "download" -> text("data")?.let { Download(text("name").orEmpty().ifEmpty { "download" }, text("mime").orEmpty(), it) }
                else -> null
            }
        }

        private fun JsonObject.flag(key: String): Boolean = this[key]?.jsonPrimitive?.booleanOrNull ?: false
    }
}

/** Where a path the page hands over goes natively. */
enum class NativeScreen { CONVERSATION, HOME, NONE }

/**
 * `/agents/<id>` a conversation; `/agents[?…]`, `/menu` and `/login…` the app's home, which shows sign-in when signed out.
 * The page hands these over in that form, the one every installed app reads; the same pages at the web app's own
 * addresses, below their frame and sandbox (`/s/<sandbox>/agents/<id>`, `/home/<sandbox>/menu`), are read alike.
 */
fun nativeScreenOf(path: String): Pair<NativeScreen, String?> {
    val route = path.substringBefore('?').substringBefore('#')
    val parts = framedPath(route.trim('/').split('/').filter(String::isNotEmpty)).second
    return when {
        parts.size >= 2 && parts[0] == "agents" -> NativeScreen.CONVERSATION to decoded(parts[1])
        parts.firstOrNull() == "agents" || parts.firstOrNull() == "menu" || parts.firstOrNull() == "login" -> NativeScreen.HOME to null
        else -> NativeScreen.NONE to null
    }
}

/** The sandbox a path the page hands over is on: its `?sandbox=`, or its frame's. Null when it names none. */
internal fun sandboxNamed(path: String): String? {
    val route = path.substringBefore('#')
    val asked = route.substringAfter('?', "").split('&').firstOrNull { it.startsWith("sandbox=") }?.substringAfter('=')
    val framed = framedPath(route.substringBefore('?').trim('/').split('/').filter(String::isNotEmpty)).first
    return (asked?.ifEmpty { null } ?: framed)?.let(::decoded)
}

// A piece of an address as the page escaped it (encodeURIComponent), read back: `+` is a plus there, never a space.
// (The charset by name: the Charset overload is API 33.)
internal fun decoded(segment: String): String = java.net.URLDecoder.decode(segment.replace("+", "%2B"), "UTF-8")

/** Acts on what the page says, on the main thread. */
internal object Bridge {
    fun heard(json: String) {
        // A download carries its whole file; the preview's log gets its kind, not its bytes.
        WebHost.heard?.invoke(if (json.contains("\"kind\":\"download\"")) "{\"kind\":\"download\"}" else json)
        when (val message = PageMessage.of(json)) {
            is PageMessage.Routed -> {
                WebHost.up()
                val landed = WebHost.routed(message.path, message.later)
                WebHost.screen?.routed(message.path, message.title, message.hasStep(landed))
                WebHost.goOn()
            }
            is PageMessage.Open -> open(message.path)
            PageMessage.SignOut -> {
                // After the web's own sign-out; the core may already be signed out, and asking again changes nothing.
                // On a managed phone the app stays signed in, and gives the page its session again when it next opens.
                val kept = WebHost.screen?.activity?.let(SignOut::kept) == true
                if (!kept) SignOut.send()
                WebHost.forget()
                home()
            }
            is PageMessage.SetLook -> {
                val screen = WebHost.screen?.activity ?: return
                Looks.choose(message.look, screen.applicationContext)
                screen.recreate()
            }
            is PageMessage.Compose -> WebHost.screen?.activity?.let {
                // Assistant only: there is one conversation to write in, and the shell under this page is it.
                val only = AppState.snapshot.assistant != null
                it.startActivity(if (only) NewAgent.intent(it, message.text) else ConversationActivity.intent(it, message.conversationId, message.text))
            }
            is PageMessage.Ask -> WebHost.screen?.activity?.let { it.startActivity(NewAgent.intent(it, message.text)) }
            PageMessage.Drawn -> WebHost.painted()
            PageMessage.Back -> WebHost.screen?.back()
            PageMessage.Paste -> WebHost.paste()
            is PageMessage.Share -> WebHost.screen?.activity?.let { share(it, message) }
            PageMessage.Notifications -> WebHost.screen?.activity?.let(PhoneSettings::notifications)
            is PageMessage.SetLanguage -> WebHost.screen?.activity?.let { PhoneSettings.language(it, message.language) }
            is PageMessage.Head -> WebHost.headed(message.title, message.own)
            is PageMessage.Places -> Sections.heard(message.sandbox, message.sections)
            is PageMessage.Board -> {
                PageBoards.heard(message.sandbox, message.board)
                PageBoards.go()
            }
            is PageMessage.Earlier -> PageBoards.found(message.sandbox, message.query, message.card)
            is PageMessage.Shell -> PageShells.heard(message.sandbox, message.shell)
            is PageMessage.Call -> WebHost.app?.let { OnCall.began(it, message.name, message.video) }
            PageMessage.CallEnded -> OnCall.over()
            is PageMessage.Download -> WebHost.screen?.activity?.let { Downloads.save(it, message.name, message.mime, message.data) }
            null -> Log.d("WebHost", "a message this app does not know")
        }
    }

    // The link alone is what is sent on: a messenger shows its title from the page itself. A mail's subject is the title.
    private fun share(context: Context, link: PageMessage.Share) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link.url)
        if (link.title.isNotEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, link.title).putExtra(Intent.EXTRA_TITLE, link.title)
        context.startActivity(Intent.createChooser(send, null))
    }

    fun open(path: String) {
        val context: Context = WebHost.screen?.activity ?: return
        val (screen, agent) = nativeScreenOf(path)
        if (screen == NativeScreen.NONE) return
        onSandbox(sandboxNamed(path)) { sandbox ->
            when {
                // Assistant only there: the shell is that conversation.
                screen == NativeScreen.HOME || Snapshot.assistantOf(sandbox) != null -> home()
                agent != null -> context.startActivity(ConversationActivity.intent(context, agent))
            }
        }
    }

    // The app draws its screens on the core's open sandbox, and the page may be on another: one it has just made, which
    // the core has not heard of yet, or heard of only as unfinished.
    private fun onSandbox(named: String?, then: (SandboxRow?) -> Unit) {
        fun row() = named?.let { sandboxOfSegment(it, AppState.snapshot.sandboxes) }
        fun move() {
            val row = row()
            if (row != null && row.id != AppState.snapshot.open) Calls.send(Request.OpenSandbox(RequestOpenSandboxInner(sandbox = row.id)))
            then(row ?: AppState.snapshot.openSandbox)
        }
        if (named == null || row()?.unfinished == false) move() else Calls.send(Request.RefreshSandboxes) { move() }
    }

    // The app's own screens: the shell's board when the page is in it; else MainActivity, which is singleTask, so
    // starting it closes every screen above it.
    private fun home() {
        val screen = WebHost.screen ?: return
        if (screen.home()) return
        screen.activity.startActivity(Intent(screen.activity, MainActivity::class.java))
    }
}
