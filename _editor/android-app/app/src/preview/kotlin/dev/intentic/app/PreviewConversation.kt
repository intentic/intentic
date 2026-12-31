package dev.intentic.app

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewGroup
import dev.intentic.app.conversation.Catalog
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.conversation.LeftDrafts
import dev.intentic.app.conversation.TurnLine
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.AskElsewhere
import dev.intentic.app.core.BarCounts
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.Booked
import dev.intentic.app.core.CameFrom
import dev.intentic.app.core.CameFromKind
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.EndingKind
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventCountsInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.LeftItem
import dev.intentic.app.core.LeftKind
import dev.intentic.app.core.LeftOver
import dev.intentic.app.core.NextMessage
import dev.intentic.app.core.NextStart
import dev.intentic.app.core.NextWay
import dev.intentic.app.core.NotifyLevel
import dev.intentic.app.core.OutcomeAsksInner
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.core.OutcomeNextMessageInner
import dev.intentic.app.core.OutcomeSessionFactsInner
import dev.intentic.app.core.OutcomeWaitTargetsInner
import dev.intentic.app.core.OutcomeWaitingInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.PressGoes
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.SessionJob
import dev.intentic.app.core.SessionParent
import dev.intentic.app.core.SessionPress
import dev.intentic.app.core.SessionWatch
import dev.intentic.app.core.TurnNow
import dev.intentic.app.core.TurnPhase
import dev.intentic.app.core.WaitLands
import dev.intentic.app.core.WaitTarget
import dev.intentic.app.core.WaitingFrom
import dev.intentic.app.core.WaitingMessage
import dev.intentic.app.core.WaitingWhy
import dev.intentic.app.core.WaitingWords
import dev.intentic.app.core.WayOut
import dev.intentic.app.state.AppState
import dev.intentic.app.core.Calls
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestFixtureAsksInner
import dev.intentic.app.core.RequestOpenFixtureInner
import dev.intentic.app.core.RequestOpenSpecimenInner
import dev.intentic.app.web.WebHost
import org.json.JSONObject
import java.io.File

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
 * ([PreviewOdd]) the same way, and `--es file /tmp/rows.json` the rows of a file this app can read: a recorded chat, drawn
 * on this computer.
 *
 * `--es state running` (or `ready`, `separate`, `idle`) gives the fixture a card on a made-up board and the session's facts, so the
 * header has its ring and `+64 −12`, `ready` puts the land row in the deck, `separate` the same work kept out of the files, and `booked` has a Continue wait for its time. `--es left one` (or `open`, `errand`,
 * `secret`, `offers`, `several`) has its last reply leave that for the reader, which the deck answers, and `--ez elsewhere true` a need of
 * its own and another chat's card wait beside it. `--es from fork` (or `review`, `test`, `ask`) starts it from another conversation, and
 * `--es turn thinking` (or `preparing`, `working`, `children`, `retrying`, `stopping`) says that is what its turn is at. `--es starts cold`
 * (or `warm`) gives the next message ways to start. `--es waits unsent` (or `booked`, `held`, `several`) has messages wait under the rows,
 * and `--es press limit` (or `goes`, `offline`, `flagged`) is how its last turn ended. `--es ask open`
 * (or `secret`, `choices`) has the turn wait on that question, `--es card purchase` (or another of [PreviewAsks]) on a card of that kind as the sandbox sends it, and
 * `--ez refused true` has every answer refused as one whose secret could not be stored. With a state it runs on Claude's
 * account `studio`: `--es account work` (or `lab`, signed out) puts it on another, and `none` on none, which leaves it to the sandbox.
 * `--es stands server` (or `several`, `watch`, `child`, `asked`, `committing`, `runner`, `requested`) is what the strips over the
 * composer say of it, and `--es role collaborator` who reads it.
 * `--ez topics true` makes it a chat kept for good, where `/clear` starts a new topic.
 * `--es mode hands-off` (or `unsaid`) is how the sandbox runs: how it lands finished work ([PreviewStage.defaults]) and the
 * words it says it in. `--es alert open` (or `late`, `failed`, `missed`) has an agent's alert stand over it ([PreviewFrame]).
 */
class PreviewConversation : ConversationActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        PreviewStage.from(this)
        if (!intent.hasExtra(EXTRA_AGENT)) intent.putExtra(EXTRA_AGENT, FIXTURE_AGENT)
        // No sandbox answers here, so the composer's model picker reads this list instead.
        if (Catalog.providers.isEmpty()) Catalog.providers = PreviewModels.PROVIDERS
        WebHost.standIn = { call, about -> if (call == "menu") PreviewPage.menuOf(about) else null }
        if ((intent.hasExtra("left") || intent.hasExtra("stands") || intent.hasExtra("card")) && !intent.hasExtra("state")) intent.putExtra("state", "idle")
        // Each opening starts unanswered, as a reply just come does.
        if (savedInstanceState == null) intent.getStringExtra("left")?.let { LeftDrafts.forget("run-$it") }
        intent.getStringExtra("state")?.let { state ->
            board(state)
            // The core's first words (no one signed in) forget every board; the made-up one is said again after them.
            keep = AppState.watch { snapshot ->
                if (snapshot.boards[SANDBOX] == null) Handler(Looper.getMainLooper()).post { if (AppState.snapshot.boards[SANDBOX] == null) board(state) }
            }
        }
        val ask = intent.getStringExtra("ask")?.let(::question)
        val refused = Outcome.Failed(OutcomeFailedInner("the sandbox did not answer", "SECRET_NOT_KEPT")).takeIf { intent.getBooleanExtra("refused", false) }
        Calls.preview = { request ->
            when (request) {
                is Request.Waiting -> Outcome.Waiting(OutcomeWaitingInner(waits(intent.getStringExtra("waits") ?: "booked".takeIf { intent.getStringExtra("state") == it })))
                is Request.WaitTargets -> Outcome.WaitTargets(OutcomeWaitTargetsInner(targets()))
                is Request.NextMessage -> Outcome.NextMessage(OutcomeNextMessageInner(next = starts(intent.getStringExtra("starts"))))
                is Request.Asks -> ask?.let { Outcome.Asks(OutcomeAsksInner(listOf(it), secrets = true)) }
                is Request.Answer, is Request.AnswerLeft -> refused
                Request.SessionDefaults -> PreviewStage.defaults(intent.getStringExtra("mode"))
                else -> null
            }
        }
        super.onCreate(savedInstanceState)
        intent.getStringExtra("turn")?.let { turn -> lineIn(window.decorView)?.show(turnAt(turn)) }
    }

    // The line under the rows, which only a run the core follows would feed.
    private fun lineIn(view: View): TurnLine? = when (view) {
        is TurnLine -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { lineIn(view.getChildAt(it)) }
        else -> null
    }

    private fun turnAt(which: String): TurnNow {
        val now = System.currentTimeMillis()
        val phase = TurnPhase.entries.first { it.name.equals(which, ignoreCase = true) }
        val refused = phase == TurnPhase.Retrying
        return TurnNow(
            phase = phase, startedAt = now - 92_000.0, children = if (phase == TurnPhase.Children) 2u else 0u,
            refused = 529u.takeIf { refused }, attempt = if (refused) 3u else 0u, retryAt = (now + 48_000.0).takeIf { refused },
        )
    }

    private fun targets(): List<WaitTarget> =
        AppState.snapshot.board.orEmpty().filter { it.parent == null && it.id != intent.getStringExtra(EXTRA_AGENT) }.zip(WaitLands.entries) { card, lands -> WaitTarget(card.id, lands) }

    // What the next message starts from (`--es starts cold|warm`).
    private fun starts(which: String?): NextMessage? {
        val whole = NextStart(NextWay.Carry, tokens = 312_000.0, summarized = false)
        val trimmed = NextStart(NextWay.Trim, tokens = 96_400.0, cleared = 41u, summarized = false)
        val fresh = NextStart(NextWay.Fresh, tokens = 14_000.0, summarized = true)
        return when (which) {
            "cold" -> NextMessage(NextWay.Trim, listOf(whole, trimmed, fresh), cold = true)
            "warm" -> NextMessage(NextWay.Carry, listOf(whole, fresh), cold = false)
            else -> null
        }
    }

    // What waits at the end of the rows (`--es waits unsent|booked|held|several`), said as long as real ones are.
    private fun waits(which: String?): List<WaitingWords> {
        val now = System.currentTimeMillis().toDouble()
        val minute = 60_000.0
        fun said(id: String, text: String, vararg files: String) = WaitingMessage(id = id, text = text, files = files.toList(), from = WaitingFrom.Person, continues = false)
        val index = said("w1", "Then add the index on `deleted_at`, and run the nightly export against it once before you land.", "docs/exports/nightly.md")
        val short = said("w2", "Keep the audit log as it is.")
        val goesOn = said("w3", "").copy(continues = true)
        return when (which) {
            "unsent" -> listOf(WaitingWords(WaitingWhy.Unsent, listOf(index, short), turn = false, appointed = false))
            "booked" -> listOf(WaitingWords(WaitingWhy.Booked, listOf(goesOn), at = now + 2 * 24 * 60 * minute, turn = false, appointed = false))
            "held" -> listOf(WaitingWords(WaitingWhy.Refused, listOf(index), turn = false, appointed = false))
            "several" -> listOf(
                WaitingWords(WaitingWhy.Turn, listOf(short), turn = false, appointed = false),
                WaitingWords(WaitingWhy.Booked, listOf(index), at = now + 40 * minute, turn = false, appointed = false),
                WaitingWords(WaitingWhy.Booked, listOf(said("w4", "Rename the billing module the same way.")), after = "rider1", afterTitle = "Rename the billing module", turn = false, appointed = false),
                WaitingWords(WaitingWhy.Stopped, listOf(said("w5", "Its owner approved: go on.").copy(from = WaitingFrom.Sandbox)), turn = false, appointed = false),
            )
            else -> emptyList()
        }
    }

    // What the turn waits on (`--es ask open|secret|choices`).
    private fun question(which: String): AskCard {
        val asked = when (which) {
            "secret" -> CardQuestion("What is the password of the staging database?", multiSelect = false, options = emptyList(), secret = true)
            "open" -> CardQuestion("What should the retired rows be called in the admin?", multiSelect = false, options = emptyList())
            else -> CardQuestion("How should the nightly check sign in to staging?", multiSelect = false, options = listOf(
                CardOption("Its own read-only user (Recommended)", "Created by the next migration.", shown = "Its own read-only user", recommended = true),
                CardOption("The app's user", "Nothing to set up, and it may write."),
            ))
        }
        return AskCard(
            index = 0u, label = asked.question, alwaysAsks = false,
            card = CardRow(kind = CardRowKind.Question, requestId = "ask-$which", pending = true, questions = listOf(asked)),
        )
    }

    private var keep: AutoCloseable? = null

    override fun onDestroy() {
        keep?.close()
        Calls.preview = null
        super.onDestroy()
    }

    // The fixture's card on a board of its own, as the core would say it, for the header's ring and the tray's count.
    private fun board(state: String) {
        val now = System.currentTimeMillis().toDouble()
        val running = state == "running"
        val card = BoardCard(
            id = FIXTURE_AGENT, title = TITLE, lane = if (running) BoardLane.Active else BoardLane.Attention, status = if (running) "working" else statusOf(state),
            working = running, unread = false, updatedAt = now, familyCalls = 0u, failureOwn = false,
            ring = Ring(segments = 5u, filled = if (running) 2u else 5u, active = if (running) 1u else 0u, asking = false, seal = if (running) RingSeal.Active else RingSeal.Open),
            answeredAt = now, calls = false, archived = false, canArchive = true, clearable = false, familyGoing = false, watching = false,
            reactions = emptyList(), branch = "agent/$FIXTURE_AGENT", diffFiles = 7u, diffInsertions = 64u, diffDeletions = 12u,
            keptSeparate = (state == SEPARATE).takeIf { it },
            model = "claude-opus-5-6", effort = "xhigh", provider = "claude", account = (intent.getStringExtra("account") ?: "studio").takeIf { it != "none" },
        )
        val riders = (1..3).map { at ->
            card.copy(id = "rider$at", title = "Rider $at", host = FIXTURE_AGENT, parent = FIXTURE_AGENT, diffFiles = null, diffInsertions = null, diffDeletions = null)
        }
        listOf(
            Event.Board(EventBoardInner(sandbox = SANDBOX, cards = listOf(card) + riders)),
            PreviewModels.usageEvent(SANDBOX, null),
            Event.Counts(EventCountsInner(SANDBOX, BarCounts(agents = 0u, workspace = 0u, messages = 0u, running = false, more = 0u, needs = emptyList(), handsOff = PreviewStage.handsOff(intent.getStringExtra("mode")), alerts = PreviewFrame.alerts(intent.getStringExtra("alert"))))),
            Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(SandboxRow(id = SANDBOX, name = "preview", role = intent.getStringExtra("role") ?: "owner", asleep = false, placement = Placement.Own, shared = false, unfinished = false)), open = SANDBOX)),
        ).forEach(AppState::apply)
    }

    // A Continue is booked where a turn died, and work kept separate is as done as any that is ready.
    private fun statusOf(state: String) = when (state) {
        "booked" -> "error"
        SEPARATE -> "ready"
        else -> state
    }

    override fun readFacts(agent: String, read: (Outcome) -> Unit) {
        val left = intent.getStringExtra("left")?.let(::leftOver)
        val state = intent.getStringExtra("state") ?: return super.readFacts(agent, read)
        val running = state == "running"
        val stands = intent.getStringExtra("stands")
        val now = System.currentTimeMillis().toDouble()
        val server = SessionJob(id = "j1", label = "Docs dev server", startedAt = now - 14 * 60_000, handed = true, ports = listOf(5173u), preview = "/browsers/preview:port:5173")
        val watch = SessionWatch(id = "w1", note = "The release workflow on main", once = false, intervalSeconds = 45u, deadlineAt = now + 5 * 60 * 60_000)
        read(Outcome.SessionFacts(OutcomeSessionFactsInner(SessionFacts(
            title = TITLE, status = statusOf(state), writing = running, branch = "agent/$agent", archived = false, reactions = emptyList(),
            notify = NotifyLevel.All, notifyDefault = NotifyLevel.All, tellWhenDone = if (running) false else null, diffFiles = 7u, diffInsertions = 64u, diffDeletions = 12u, jobs = listOfNotNull(
                server.takeIf { stands == "server" || stands == "several" },
                SessionJob(id = "j2", label = "npm login", startedAt = now - 3 * 60_000, waitingSince = now - 2 * 60_000, program = "npm").takeIf { stands == "several" },
            ),
            watches = listOf(watch).filter { stands == "watch" || stands == "several" },
            parent = SessionParent("rider1", "Ship the new export").takeIf { stands == "child" },
            asksToRead = if (stands == "asked") listOf("Bo Lindqvist", "cy@example.com") else emptyList(),
            uncommitted = 3u.takeIf { stands == "committing" }, landRequested = stands == "requested",
            wayOut = WayOut(workspace = false, repeats = 1u, runner = "gpu-box").takeIf { stands == "runner" },
            left = left, secrets = true, topics = intent.getBooleanExtra("topics", false),
            keptSeparate = state == SEPARATE, editsInWay = false, press = intent.getStringExtra("press")?.let(::press), harness = "native",
            cameFrom = CameFromKind.entries.firstOrNull { it.name.equals(intent.getStringExtra("from"), ignoreCase = true) }?.let { CameFrom(agent = "source", kind = it, title = "Rename the billing module", gone = false) },
            elsewhere = if (!intent.getBooleanExtra("elsewhere", false)) emptyList() else listOf(
                AskElsewhere(agent = agent, need = "need-1", title = "Approve the release of 2.4 to production"),
                AskElsewhere(agent = "rider1", title = "Rename the billing module"),
            ),
        ))))
    }

    // How the last turn ended (`--es press limit|goes|offline|flagged`), and what carries it on.
    private fun press(which: String): SessionPress {
        val back = System.currentTimeMillis() + 3.2 * 60 * 60_000
        return when (which) {
            "limit" -> SessionPress(EndingKind.Limit, held = true, ran = true, resetsAt = back)
            "goes" -> SessionPress(EndingKind.Limit, held = true, ran = true, resetsAt = back, goes = PressGoes.Time, goesAt = back + 60_000)
            "offline" -> SessionPress(EndingKind.Offline, held = false, ran = true, goes = PressGoes.Online)
            else -> SessionPress(EndingKind.Flagged, held = false, ran = true)
        }
    }

    // What the last reply left (`--es left one|open|errand|secret|offers|several`), said as long as real ones are.
    private fun leftOver(which: String): LeftOver {
        val one = LeftItem("q1", "Should the retired rows be deleted for good after 90 days, or kept for the audit log?", LeftKind.YesNo, secret = false, ends = false)
        val open = LeftItem("q2", "Which customers should get the new export first?", LeftKind.Open, secret = false, ends = false)
        val errand = LeftItem("q3", "Sign in to the staging database once, so the nightly check can read it.", LeftKind.Errand, secret = false, ends = false)
        val secret = LeftItem("q4", "The sudo password of the build machine, to install the new compiler.", LeftKind.Secret, secret = true, ends = false)
        val offers = listOf(
            LeftItem("o1", "Move the remaining three callers of `allUsers()` over to `liveUsers()`.", LeftKind.Offer, secret = false, ends = false),
            LeftItem("o2", "Add an index on `deleted_at`, which the nightly export would use.", LeftKind.Offer, secret = false, ends = false),
            LeftItem("o3", "Publish the package, which needs the registry's token.", LeftKind.Offer, secret = true, ends = false),
        )
        return LeftOver("run-$which", when (which) {
            "one" -> listOf(one)
            "open" -> listOf(open)
            "errand" -> listOf(errand)
            "secret" -> listOf(secret)
            "offers" -> offers
            else -> listOf(one, secret, errand) + offers
        })
    }

    override fun open(agent: String, failed: (String) -> Unit) {
        val odd = intent.getBooleanExtra("odd", false)
        val file = intent.getStringExtra("file")
        val card = intent.getStringExtra("card")
        if (card != null || odd || file != null || intent.getBooleanExtra("specimen", false)) {
            val specimen = when {
                card != null -> PreviewAsks.rows(card)
                file != null -> File(file).readText()
                odd -> PreviewOdd.rows()
                else -> assets.open(SPECIMEN).use { it.readBytes().decodeToString() }
            }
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
        const val SEPARATE = "separate"
        const val TAG = "Spike"
        const val SPECIMEN = "specimen.json"
        /** One entry of the long block of code. */
        const val CODE = "// Step %1\$d: rows older than the date go.\nexport const purge%1\$d = async (before: Date) => {\n    const rows = await db.select().from(users);\n    return rows.filter((row) => row.age > %1\$d);\n};\n\n"
        const val FIXTURE_AGENT = "fixture"
        const val SANDBOX = "preview"
        const val TITLE = "Migrate the users table to soft deletes"
    }
}
