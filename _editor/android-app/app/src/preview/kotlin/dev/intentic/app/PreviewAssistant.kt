package dev.intentic.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import dev.intentic.app.core.Calls
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventLinkInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.EventSessionInner
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.LinkStateReconnectingInner
import dev.intentic.app.core.NotifyLevel
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeCommandsInner
import dev.intentic.app.core.OutcomeDraftInner
import dev.intentic.app.core.OutcomeSentInner
import dev.intentic.app.core.OutcomeSessionFactsInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenSpecimenInner
import dev.intentic.app.core.SandboxAccess
import dev.intentic.app.core.SandboxAccessAssistantInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.push.Notice
import dev.intentic.app.push.Offers
import dev.intentic.app.push.Shade
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.MainActivity
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Debug builds only. The app for a user whose access is assistant only (`shell/AssistantShell.kt`), on a made-up
 * sandbox, as PreviewBoard does for the board: `adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewAssistant`. The core
 * stays signed out; the conversation's rows are its specimen, and what is written is answered here.
 *
 * `--ez empty true` is one nobody has spoken in; `--ez several true` adds two more sandboxes, one of them whole;
 * `--es link lost` a link that is down; `--es access unread` a sandbox that has not said its access yet;
 * `--es held yours` (or `clash`, `next`, `maintainer`) its work not landed yet, and why; `--es then full` (or `removed`)
 * changes the access [THEN_MS] in. `--ez notify true` posts what the assistant says as the notification of a push.
 * `--es theme light` (or `dark`) wears that look for this process.
 */
class PreviewAssistant : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PreviewStage.from(this)
        said = if (intent.getBooleanExtra("empty", false)) emptyList() else TALK
        Calls.preview = ::answer
        // After the core's first word, which would otherwise come after the fixture and sign it out.
        var heard = false
        var watch: AutoCloseable? = null
        watch = AppState.watch { snapshot ->
            if (snapshot.session != null && !heard) {
                heard = true
                main.post {
                    watch?.close()
                    show()
                }
            }
        }
    }

    private fun show() {
        val several = intent.getBooleanExtra("several", false)
        held = intent.getStringExtra("held")
        val access = if (intent.getStringExtra("access") == "unread") null else SandboxAccess.Assistant(SandboxAccessAssistantInner(HOME, opened = said.isNotEmpty(), lands = held != "maintainer"))
        val others = if (several) listOf(row("sb2", "acme-shop", "owner", SandboxAccess.Full), row("sb3", "garden", "guest", access)) else emptyList()
        val link = if (intent.getStringExtra("link") == "lost") LinkState.Reconnecting(LinkStateReconnectingInner(retryInMs = 4_000u)) else LinkState.Live
        listOf(
            Event.Session(EventSessionInner(SessionState.SignedIn(SessionStateSignedInInner("preview@example.com")))),
            Event.Board(EventBoardInner(sandbox = OPEN, cards = emptyList())),
            Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(row(OPEN, "house", "guest", access)) + others, open = OPEN)),
            Event.Link(EventLinkInner(sandbox = OPEN, state = link)),
        ).forEach(AppState::apply)
        if (intent.getStringExtra("then") != "removed") PreviewStage.keep(Event.Sandboxes(EventSandboxesInner(sandboxes = AppState.snapshot.sandboxes, open = OPEN)))
        if (intent.getBooleanExtra("notify", false)) {
            val words = Notice("turn-$HOME", OPEN, "Your assistant", TOLD, "/?conversation=$HOME", waiting = false, silent = false)
            Shade(applicationContext).post(words, Offers.of(words, asks = null, card = null, canLand = false))
        } else {
            startActivity(Intent(this, MainActivity::class.java))
        }
        when (intent.getStringExtra("then")) {
            "full" -> main.postDelayed({ AppState.apply(Event.Sandboxes(EventSandboxesInner(listOf(row(OPEN, "house", "writer", SandboxAccess.Full)) + others, OPEN))) }, THEN_MS)
            "removed" -> main.postDelayed({ AppState.apply(Event.Sandboxes(EventSandboxesInner(others, others.firstOrNull()?.id))) }, THEN_MS)
        }
        finish()
    }

    private companion object {
        const val HOME = "home-1k2x9qf0c81d4e"
        const val OPEN = "sb1"
        const val THEN_MS = 4_000L
        const val TOLD = "Twenty minutes of videos so far today. Your notes for the talk are ready when you are: I put your three examples at the top, with one question under each."
        val main = Handler(Looper.getMainLooper())

        fun said(role: String, text: String) = JsonObject(mapOf("role" to JsonPrimitive(role), "text" to JsonPrimitive(text), "run" to JsonPrimitive("r1")))

        val TALK = listOf(
            said("user", "Can you help me plan the talk I give on Friday? I have three evenings."),
            said("assistant", "Yes. Three evenings are enough:\n\n1. **Tonight:** what the talk says, in one sentence\n2. **Wednesday:** the slides, ten at most\n3. **Thursday:** say it aloud twice, then an early night\n\nShall I ask you a few questions to start on tonight's?"),
            said("user", "Yes, five short ones please"),
            said("assistant", "Here they are:\n\n1. Who is listening?\n2. What do they know already?\n3. What should they remember a week later?\n4. Which example shows it best?\n5. What would you leave out if you had half the time?\n\nWrite your answers here when you are ready."),
        )

        /** The conversation's rows as they stand, grown by what is written. */
        var said: List<JsonObject> = emptyList()

        /** Why its work has not landed, while it has not (`--es held`). */
        var held: String? = null

        fun row(id: String, name: String, role: String, access: SandboxAccess?) =
            SandboxRow(id = id, name = name, role = role, asleep = false, placement = Placement.Own, shared = role != "owner", unfinished = false, access = access)

        fun answer(request: Request): Outcome? = when (request) {
            is Request.OpenConversation -> Outcome.Done.also { if (said.isNotEmpty()) shown() }
            is Request.Send -> {
                said = said + said("user", request.content.text)
                shown()
                Outcome.Sent(OutcomeSentInner(agent = HOME, queued = false))
            }
            is Request.OpenSandbox -> Outcome.Done.also { AppState.apply(Event.Sandboxes(EventSandboxesInner(AppState.snapshot.sandboxes, request.content.sandbox))) }
            is Request.SessionFacts -> Outcome.SessionFacts(OutcomeSessionFactsInner(SessionFacts(
                status = when (held) {
                    null -> "idle"
                    "yours", "clash" -> "conflict"
                    else -> "ready"
                },
                writing = false, archived = false, reactions = emptyList(), notifyDefault = NotifyLevel.All, jobs = emptyList(), elsewhere = emptyList(), secrets = false, keptSeparate = false,
                editsInWay = held == "yours", harness = "native",
            )))
            is Request.Commands -> Outcome.Commands(OutcomeCommandsInner(emptyList()))
            is Request.Draft -> Outcome.Draft(OutcomeDraftInner(DraftWords("", emptyList())))
            is Request.KeepDraft -> Outcome.Done
            else -> null
        }

        private fun shown() = Calls.send(Request.OpenSpecimen(RequestOpenSpecimenInner(agent = HOME, json = JsonArray(said).toString())))
    }
}
