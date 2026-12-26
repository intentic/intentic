package dev.intentic.app

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import dev.intentic.app.conversation.Catalog
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.core.AccountChoice
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.NotifyLevel
import dev.intentic.app.core.OutcomeSessionFactsInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.state.AppState
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestFixtureAsksInner
import dev.intentic.app.core.RequestOpenFixtureInner
import dev.intentic.app.core.RequestOpenSpecimenInner
import org.json.JSONObject

/** The conversation the previews show, which the core opens and streams itself. */
internal const val FIXTURE = "soft-deletes.json"

/**
 * Debug builds only. The conversation screen over the spike's fixture (`_editor/mobile-core/fixtures/soft-deletes.json`), which the
 * core opens and streams itself (OpenFixture), so no sandbox or sign-in is needed. It takes the spike bench's extras
 * and says `SPIKE_READY` as the spike's arms do, so the bench can measure the real app as one more arm:
 * `adb shell am start -S -W -n dev.intentic.app.debug/dev.intentic.app.PreviewConversation --ei rows 2000 --ez stream true`. With
 * `--ei prose 30` each streamed answer is that many times as long, with `--es one code` (or `list`) it is one block of code (or
 * one list) of that many entries, and with `--ez asks true` the fixture also waits on a card of each kind a person answers, for
 * the deck over the composer.
 *
 * With `--ez specimen true` it shows the core's specimen instead (`_editor/mobile-core/fixtures/specimen.json`): one of
 * every kind of row a transcript has, to look at in light and dark. `--ez odd true` shows words that break layouts
 * ([PreviewOdd]) the same way.
 *
 * `--es state running` (or `ready`, `idle`) gives the fixture a card on a made-up board and the session's facts, so the
 * header has its ring and `+64 −12`, and `ready` puts the land row in the deck.
 */
class PreviewConversation : ConversationActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        PreviewStage.from(this)
        if (!intent.hasExtra(EXTRA_AGENT)) intent.putExtra(EXTRA_AGENT, FIXTURE_AGENT)
        // No sandbox answers here, so the composer's model picker reads this list instead.
        if (Catalog.providers.isEmpty()) Catalog.providers = MODELS
        intent.getStringExtra("state")?.let { state ->
            board(state)
            // The core's first words (no one signed in) forget every board; the made-up one is said again after them.
            keep = AppState.watch { snapshot ->
                if (snapshot.boards[SANDBOX] == null) Handler(Looper.getMainLooper()).post { if (AppState.snapshot.boards[SANDBOX] == null) board(state) }
            }
        }
        super.onCreate(savedInstanceState)
    }

    private var keep: AutoCloseable? = null

    override fun onDestroy() {
        keep?.close()
        super.onDestroy()
    }

    // The fixture's card on a board of its own, as the core would say it, for the header's ring and the tray's count.
    private fun board(state: String) {
        val now = System.currentTimeMillis().toDouble()
        val running = state == "running"
        val card = BoardCard(
            id = FIXTURE_AGENT, title = TITLE, lane = if (running) BoardLane.Active else BoardLane.Attention, status = if (running) "working" else state,
            working = running, unread = false, updatedAt = now, familyCalls = 0u, failureOwn = false,
            ring = Ring(segments = 5u, filled = if (running) 2u else 5u, active = if (running) 1u else 0u, asking = false, seal = if (running) RingSeal.Active else RingSeal.Open),
            answeredAt = now, calls = false, archived = false, canArchive = true, clearable = false, familyGoing = false, watching = false,
            reactions = emptyList(), branch = "agent/$FIXTURE_AGENT", diffFiles = 7u, diffInsertions = 64u, diffDeletions = 12u,
            model = "claude-opus-4-5", effort = "xhigh",
        )
        val riders = (1..3).map { at ->
            card.copy(id = "rider$at", title = "Rider $at", host = FIXTURE_AGENT, parent = FIXTURE_AGENT, diffFiles = null, diffInsertions = null, diffDeletions = null)
        }
        listOf(
            Event.Board(EventBoardInner(sandbox = SANDBOX, cards = listOf(card) + riders)),
            Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(SandboxRow(id = SANDBOX, name = "preview", role = "owner", asleep = false, placement = Placement.Own, shared = false, unfinished = false)), open = SANDBOX)),
        ).forEach(AppState::apply)
    }

    override fun readFacts(agent: String, read: (Outcome) -> Unit) {
        val state = intent.getStringExtra("state") ?: return super.readFacts(agent, read)
        val running = state == "running"
        read(Outcome.SessionFacts(OutcomeSessionFactsInner(SessionFacts(
            title = TITLE, status = state, writing = running, branch = "agent/$agent", archived = false, reactions = emptyList(),
            notifyDefault = NotifyLevel.All, diffFiles = 7u, diffInsertions = 64u, diffDeletions = 12u, jobs = emptyList(),
        ))))
    }

    override fun open(agent: String, failed: (String) -> Unit) {
        val odd = intent.getBooleanExtra("odd", false)
        if (odd || intent.getBooleanExtra("specimen", false)) {
            val specimen = if (odd) PreviewOdd.rows() else assets.open(SPECIMEN).use { it.readBytes().decodeToString() }
            Calls.send(Request.OpenSpecimen(RequestOpenSpecimenInner(agent = agent, json = specimen))) { outcome ->
                if (outcome is Outcome.Failed) Log.e(TAG, "the specimen did not open: ${outcome.content.message}")
            }
            return
        }
        val json = assets.open(FIXTURE).use { it.readBytes().decodeToString() }.let { fixture ->
            val times = intent.getIntExtra("prose", 1)
            val one = intent.getStringExtra("one")
            if (times == 1 && one == null) fixture else JSONObject(fixture).apply {
                getJSONObject("stream").run {
                    put("prose", when (one) {
                        "code" -> "```ts\n${(1..times).joinToString("") { CODE.format(it) }}```\n"
                        "list" -> (1..times).joinToString("\n") { "- Entry $it: `liveUsers()` filters on `deleted_at`, so every **read path** skips a retired row." }
                        else -> "${getString("prose")}\n\n".repeat(times)
                    })
                }
            }.toString()
        }
        val stream = intent.getBooleanExtra("stream", false)
        val request = RequestOpenFixtureInner(
            agent = agent,
            json = json,
            rows = intent.getIntExtra("rows", 2000).toUInt(),
            streamMs = if (stream) intent.getIntExtra("streamMs", 10_000).toUInt() else 0u,
            streamDelayMs = intent.getIntExtra("streamDelayMs", 1_500).toUInt(),
        )
        Calls.send(Request.OpenFixture(request)) { outcome ->
            if (outcome is Outcome.Failed) Log.e(TAG, "the fixture did not open: ${outcome.content.message}")
            else if (intent.getBooleanExtra("asks", false)) Calls.send(Request.FixtureAsks(RequestFixtureAsksInner(agent)))
        }
    }

    // The spike's start rule: process start to the first
    // frame with rows, read as the spike reads it, first thing after that frame.
    override fun rowsDrawn(count: Int) {
        super.rowsDrawn(count)
        Handler(Looper.getMainLooper()).postAtFrontOfQueue {
            Log.i(TAG, "SPIKE_READY arm=app rows=$count ms=${SystemClock.uptimeMillis() - Process.getStartUptimeMillis()}")
        }
    }

    private companion object {
        const val TAG = "Spike"
        const val SPECIMEN = "specimen.json"
        /** One entry of the long block of code. */
        const val CODE = "// Step %1\$d: rows older than the date go.\nexport const purge%1\$d = async (before: Date) => {\n    const rows = await db.select().from(users);\n    return rows.filter((row) => row.age > %1\$d);\n};\n\n"
        const val FIXTURE_AGENT = "fixture"
        const val SANDBOX = "preview"
        const val TITLE = "Migrate the users table to soft deletes"
        /** Claude's sign-in ladder, Low to Max (`effortScale.ts`). */
        val CLAUDE_LADDER = listOf("low", "medium", "high", "xhigh", "max")
        val MODELS = listOf(
            ModelProvider(
                id = "claude",
                label = "Claude Code",
                runnable = true,
                defaultModel = "claude-opus-4-5",
                models = listOf(
                    ModelChoice("claude-opus-4-5", "Opus 4.5", "Hard problems, long tasks", reasoning = true, fast = false, efforts = CLAUDE_LADDER),
                    ModelChoice("claude-sonnet-4-5", "Sonnet 4.5", "Everyday coding", reasoning = true, fast = false, efforts = listOf("low", "medium", "high")),
                    ModelChoice("claude-haiku-4-5", "Haiku 4.5", "Quick edits", reasoning = false, fast = true, efforts = emptyList()),
                ),
                accounts = listOf(
                    AccountChoice("work", "Work", "work@example.com", used = 0.35, needsSignIn = false),
                    AccountChoice("home", "Home", "home@example.com", used = 1.0, resetsAt = (System.currentTimeMillis() + 3 * 60 * 60 * 1000L).toDouble(), needsSignIn = false),
                ),
                mark = "claude",
                ladder = CLAUDE_LADDER,
            ),
            ModelProvider(
                id = "codex",
                label = "Codex",
                runnable = true,
                defaultModel = "gpt-5",
                models = listOf(ModelChoice("gpt-5", "GPT-5", null, reasoning = true, fast = false, efforts = listOf("minimal", "low", "medium", "high"))),
                accounts = emptyList(),
                mark = "codex",
                ladder = listOf("low", "medium", "high", "xhigh"),
            ),
        )
    }
}
