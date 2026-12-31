package dev.intentic.app

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.FileProvider
import androidx.core.graphics.createBitmap
import dev.intentic.app.board.AskSource
import dev.intentic.app.board.BoardAsks
import dev.intentic.app.board.SearchWords
import dev.intentic.app.core.AskCard
import dev.intentic.app.conversation.Catalog
import dev.intentic.app.conversation.Fresh
import dev.intentic.app.core.AgentHit
import dev.intentic.app.core.AutoApproveMark
import dev.intentic.app.core.BarCounts
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.Booked
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardGroup
import dev.intentic.app.core.CardOption
import dev.intentic.app.core.CardQuestion
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CardReaction
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.CheckKind
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.Event
import dev.intentic.app.core.EventBoardInner
import dev.intentic.app.core.EventCountsInner
import dev.intentic.app.core.EventLinkInner
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.EventSessionInner
import dev.intentic.app.core.EventWaitingInner
import dev.intentic.app.core.FailureKind
import dev.intentic.app.core.ForkFiles
import dev.intentic.app.core.ForkOf
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.SandboxLogo
import dev.intentic.app.core.SandboxLogoDrawingInner
import dev.intentic.app.core.SandboxLogoGlyphInner
import dev.intentic.app.core.SandboxLogoPictureInner
import dev.intentic.app.core.LinkStatePasskeyRequiredInner
import dev.intentic.app.core.LinkStateReconnectingInner
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.NeedsKind
import dev.intentic.app.core.NeedsRow
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeAgentHitsInner
import dev.intentic.app.core.OutcomeAsksInner
import dev.intentic.app.core.OutcomeCardsInner
import dev.intentic.app.core.OutcomeDraftInner
import dev.intentic.app.core.OutcomeFailedInner
import dev.intentic.app.core.OutcomeModelsInner
import dev.intentic.app.core.OutcomePlacedOnInner
import dev.intentic.app.core.OutcomeRunnersInner
import dev.intentic.app.core.OutcomeSealInner
import dev.intentic.app.core.OutcomeStartElsewhereInner
import dev.intentic.app.core.OutcomeSentInner
import dev.intentic.app.core.OutcomeUploadedInner
import dev.intentic.app.core.Placement
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestOpenFixtureInner
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.RunnerChoice
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SandboxWaiting
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.core.Standing
import dev.intentic.app.core.StartPlace
import dev.intentic.app.core.WhenAway
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.shell.AccountPlaces
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.web.WebHost
import java.io.File
import java.util.UUID

/**
 * Debug builds only. Says a made-up signed-in state into AppState, as the core would, and opens the app on it, so the
 * board's layout can be looked at without signing in to anything:
 * `adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewBoard`. The core itself stays signed out, so nothing here reaches
 * the network, and the next real Session event puts the app back where the core says it is. `--es link passkey` (or
 * `addPasskey`) shows the banner of a sandbox that asks for a passkey, `--es link lost` a link that is down.
 * `--es web http://127.0.0.1:47148/demo` points the shell's web tabs at a demo copy of the web editor, as PreviewWeb
 * does. `--ez away true` lights the board's moon: the owner said they were leaving an hour ago (redesign area 3b). `--es theme
 * light` (or `dark`, `system`) wears that look for this process, as PreviewLook does, so a cold start can be timed in
 * either look whatever the phone's own setting. `--ez running false` has nothing running: no turning mark on Run, and
 * no agent at work whose clock counts the seconds, so a board standing still has nothing on it that moves. `--ei rows 60`
 * has every card open into PreviewConversation's fixture with that many rows, so opening one can be timed.
 *
 * What the accounts have left stands over the lanes ([PreviewModels]): `--es usage one` has a single provider's, `--es
 * usage none` nothing measured. A message waits as a draft, and Draft in the New agent sheet keeps another beside it.
 *
 * `--es cards none` is a sandbox where no agent works, with an archive; `--es cards offline` one whose internet went;
 * `--es cards odd` words that break layouts ([PreviewOdd]); `--es cards many` a busy day's lanes, each past what it
 * draws at once.
 *
 * What stands around and over the screens is [PreviewFrame]'s: `--es alert open` (or `late`, `failed`, `missed`) an
 * agent's alert, `--es page busy` (or `failed`, `calm`) what the page says of the dock, More and the sandboxes, `--es call
 * voice` (or `video`) a call that is on.
 *
 * The board's own requests are answered here too ([FixtureAsks.board]): a card archived, restored or continued moves,
 * and a search finds what [FixtureAsks.said] quotes, the archive's one card included ("the invoices").
 *
 * The Attention lane holds a waiting card of each kind with its answer (redesign area 5): a question whose choices fit,
 * a plan, work ready to land, a failure, a permission, a question that does not fit and an offer. The board's answers
 * read and answer them here ([FixtureAsks]), so the answer sheet walks them and an answer moves its card on.
 *
 * What the web page says of the board stands among the cards as it would with a page behind the app ([PreviewPage]). `--es role
 * viewer` (or any other) has the reader in the sandbox as that, for what it leaves off.
 *
 * Redesign area 6: the fixture is said once the core has said its own first word (that nobody is signed in), so a cold
 * start shows it too. `--ez newagent true` opens the New agent sheet over it, `--ez dictate true` the sheet with
 * dictation, `--es fork p1` a fork of that card's conversation in it, `--es fresh p1` a review of its work, `--ez unconnected true` has no model connected
 * and `--es room offered` (or `moved`) another computer with more room than this busy one;
 * a share sent here (`-a android.intent.action.SEND …`) is handed on to the app as another app's would be. `--es mode
 * hands-off` (or `unsaid`) is how the sandbox runs: how it lands finished work ([PreviewStage.defaults]) and the words it
 * says it in, with one card's work kept separate.
 * The requests the sheet makes of a sandbox (who reads a new agent, the models, the runners, an upload, the draft, the
 * first message) are answered here ([Calls.preview]): a sent one puts its card at the top of Active, as the core does.
 */
class PreviewBoard : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PreviewStage.from(this)
        intent.getStringExtra("web")?.let {
            WebHost.base = it
            WebHost.sessionless = true
            WebHost.heard = { message -> Log.i("WebBridge", message) }
        }
        unconnected = intent.getBooleanExtra("unconnected", false)
        mode = intent.getStringExtra("mode")
        opened = intent.getIntExtra("rows", 0)
        Catalog.providers = models()
        drafts.clear()
        PreviewModels.reset(drafts = intent.getStringExtra("cards") == null)
        Calls.preview = ::answer
        // After the core's first word, which would otherwise come after the fixture and sign it out.
        if (AppState.snapshot.session != null) {
            show()
            return
        }
        var heard = false
        var watch: AutoCloseable? = null
        watch = AppState.watch { snapshot ->
            if (snapshot.session != null && !heard) {
                heard = true
                Handler(Looper.getMainLooper()).post {
                    watch?.close()
                    show()
                }
            }
        }
    }

    private fun show() {
        val now = System.currentTimeMillis().toDouble()
        val minute = 60_000.0
        fun ring(segments: Int = 1, filled: Int = 0, active: Int = 0, asking: Boolean = false, seal: RingSeal = RingSeal.Open) =
            Ring(segments = segments.toUInt(), filled = filled.toUInt(), active = active.toUInt(), asking = asking, seal = seal)
        fun card(id: String, title: String?, lane: BoardLane, ago: Double, status: String = "idle") =
            BoardCard(
                id = id, title = title, lane = lane, status = status, working = false, unread = false, updatedAt = now - ago,
                familyCalls = 0u, failureOwn = false, ring = ring(seal = if (lane == BoardLane.Finished) RingSeal.Closed else RingSeal.Open),
                answeredAt = now - ago, calls = false, archived = false, canArchive = true, clearable = lane == BoardLane.Finished,
                familyGoing = false, watching = false, reactions = emptyList(), branch = "agent/$id",
            )
        val asks = FixtureAsks.reset()
        val running = intent.getBooleanExtra("running", true)
        val cards = (listOf(
            // The mock's Attention lane: a question answered on the card, a plan, work ready to land, a failure.
            card("q1", "Pick the checkout flow for annual plans", BoardLane.Attention, 2 * minute, "awaiting")
                .copy(standing = Standing.Question, ring = ring(4, 1, 1, asking = true), checklistDone = 1u, checklistTotal = 4u, ask = asks.getValue("q1").board),
            card("p1", "Soft deletes for users", BoardLane.Attention, 6 * minute, "awaiting")
                .copy(standing = Standing.ApprovalNeeded, ring = ring(active = 1, asking = true), ask = asks.getValue("p1").board),
            card("r1", "Annual pricing copy", BoardLane.Attention, 12 * minute, "ready")
                .copy(standing = Standing.Updated, unread = true, ring = ring(3, 3, seal = RingSeal.Open), checklistDone = 3u, checklistTotal = 3u,
                    diffFiles = 7u, diffInsertions = 64u, diffDeletions = 12u),
            card("a2", "Regenerate the OpenAPI client", BoardLane.Attention, 18 * minute, "error")
                .copy(standing = Standing.Error, failure = "Claude Code process exited with code 1", continues = true),
            // The other kinds of waiting: a permission, a question too wide for the card, an offer (the conversation's).
            card("m1", "Run the staging migration", BoardLane.Attention, 21 * minute, "awaiting")
                .copy(standing = Standing.Permission, ring = ring(active = 1, asking = true), ask = asks.getValue("m1").board),
            card("n1", "Name the billing module", BoardLane.Attention, 24 * minute, "awaiting")
                .copy(standing = Standing.Question, ring = ring(active = 1, asking = true), ask = asks.getValue("n1").board),
            card("o1", "Charge annual plans in test mode", BoardLane.Attention, 27 * minute, "awaiting")
                .copy(standing = Standing.SetupNeeded, ring = ring(active = 1, asking = true)),
            card("lo", "Retire deleted users", BoardLane.Attention, 28 * minute, "idle")
                .copy(standing = Standing.LeftOpen, asked = "Should the retired rows be deleted for good after 90 days, or kept for the audit log?"),
            card("a3", "Retry with backoff in the upload client", BoardLane.Attention, 30 * minute, "error")
                .copy(standing = Standing.Held, failure = "The workspace copy can't be set up", failureKind = FailureKind.Held),
            card("w1", "Bridge the conversation rows", BoardLane.Active, 0.5 * minute, "working")
                .copy(working = true, startedAt = now - 245_000, activity = "Edit src/conversation/row.rs", checklistDone = 2u, checklistTotal = 5u,
                    ring = ring(5, 2, 1), autoApprove = AutoApproveMark.Own, familyGoing = true,
                    reactions = listOf(CardReaction(emoji = "👍", count = 2u, mine = true), CardReaction(emoji = "🚀", count = 1u, mine = false)),
                    model = "claude-opus-5-6"),
            card("s1", "Write the row tests", BoardLane.Active, minute, "working")
                .copy(working = true, startedAt = now - 65_000, host = "w1", parent = "w1", ring = ring(active = 1), autoApprove = AutoApproveMark.Inherited),
            card("s2", "Check the Polish plurals", BoardLane.Attention, minute, "awaiting")
                .copy(standing = Standing.Permission, host = "w1", parent = "w1", calls = true),
            card("s3", "Read the old adapter", BoardLane.Finished, 9 * minute).copy(host = "w1", parent = "w1"),
            card("w2", null, BoardLane.Active, 14 * minute, "working")
                .copy(working = true, startedAt = now - 14 * minute, activity = "cargo test --manifest-path _editor/mobile-core/Cargo.toml"),
            // Its turn died on a spent allowance, and a Continue is booked for when that is back; another waits on a land.
            card("b1", "Rewrite the compare pages' content", BoardLane.Active, 40 * minute, "error")
                .copy(standing = Standing.Scheduled, booked = Booked(at = now + 2.0 * 24 * 60 * minute, turn = false), group = CardGroup.Next),
            card("b2", "Announce soft deletes", BoardLane.Active, 50 * minute)
                .copy(standing = Standing.Scheduled, booked = Booked(after = "Soft deletes for users", turn = false), group = CardGroup.Next),
            card("f1", "Phase 0 skeleton", BoardLane.Finished, 3 * 60 * minute, "landed").copy(ring = ring(seal = RingSeal.Closed, filled = 1)),
            card("f2", "Fix the flaky upload test", BoardLane.Finished, 2 * 24 * 60 * minute, "stopped").copy(standing = Standing.Stopped),
            card("f3", "Older work", BoardLane.Finished, 9 * 24 * 60 * minute).copy(watching = true, group = CardGroup.Routines),
        ) + listOf(
            card("f4", "Try the new checkout layout", BoardLane.Finished, 10 * 24 * 60 * minute, "ready")
                .copy(keptSeparate = true, diffFiles = 4u, diffInsertions = 38u, diffDeletions = 9u),
        ).filter { PreviewStage.handsOff(mode) }).map { if (running) it else it.copy(working = false, startedAt = null) }
        // Their logos: acme-shop's an uploaded picture, website's made with the web's Stylize logo, side-project's an
        // uploaded SVG, docs-site none. `--es logo svg` opens the board on that SVG.
        val sandboxes = listOf(
            SandboxRow(id = "demo", name = "acme-shop", role = intent.getStringExtra("role") ?: "owner", asleep = false, placement = Placement.Own, placementDetail = "z440", shared = false, unfinished = false, logo = if (intent.getStringExtra("logo") == "svg") LOGO_DRAWING else SandboxLogo.Picture(SandboxLogoPictureInner(logoPicture()))),
            SandboxRow(id = "sb2", name = "website", role = "maintainer", asleep = true, placement = Placement.Cloud, placementDetail = "fra", shared = true, hostedState = "asleep", unfinished = false, logo = SandboxLogo.Glyph(SandboxLogoGlyphInner(icon = "globe", color = "#2b8fd9"))),
            SandboxRow(id = "sb3", name = "side-project", role = "owner", asleep = false, placement = Placement.Own, shared = false, unfinished = true, logo = LOGO_DRAWING),
            SandboxRow(id = "sb4", name = "docs-site", role = "writer", asleep = false, placement = Placement.Cloud, shared = true, unfinished = false),
        )
        // The bottom bar's counts and More's Needs you, and what waits in the other sandboxes (redesign area 3). The open
        // one is the demo's own (id `demo`), so `--es web` shows its pages. Agents counts the Attention lane as the core
        // does (FixtureAsks.counted); More's Devices says three computers live, and the moon has its setting (area 3b).
        val away = WhenAway(
            carryOn = true, afterMinutes = 30u, defer = false,
            leftAt = if (intent.getBooleanExtra("away", false)) now - 60 * minute else null,
        )
        val counts = BarCounts(
            agents = 0u, workspace = 6u, messages = 2u, running = running, more = 0u,
            needs = listOf(
                NeedsRow(kind = NeedsKind.BackupDamagedOutside, owed = true, count = 0u, subject = "nova", since = now - 60 * minute),
                NeedsRow(kind = NeedsKind.Unread, owed = true, count = 2u),
                NeedsRow(kind = NeedsKind.Contacts, owed = true, count = 1u),
            ),
            live = 3u, whenAway = away, handsOff = PreviewStage.handsOff(mode), alerts = PreviewFrame.alerts(intent.getStringExtra("alert")),
        )
        FixtureAsks.counts = counts
        // The account's deleted sandboxes that can still come back, as the platform would say them.
        AccountPlaces.ask = { answered -> answered(DELETED) }
        val waiting = listOf(SandboxWaiting(sandbox = "sb2", needsYou = 2u, working = 0u, asleep = true), SandboxWaiting(sandbox = "sb4", needsYou = 0u, asleep = false))
        val board = when (intent.getStringExtra("cards")) {
            "none" -> emptyList()
            "offline" -> listOf(card("off", "Regenerate the OpenAPI client", BoardLane.Attention, 18 * minute, "error").copy(standing = Standing.Failure, failure = "Connection error.", failureKind = FailureKind.Offline, continues = true))
            "odd" -> PreviewOdd.TITLES.flatMapIndexed { at, words ->
                listOf(
                    card("odd$at", words, BoardLane.Attention, at * minute, "error").copy(standing = Standing.Error, failure = words, continues = true),
                    card("oddrun$at", words, BoardLane.Active, at * minute, "working").copy(working = true, startedAt = now - 65_000, activity = words),
                )
            }
            // Three at work and nine booked for tonight, then sixty finished: a third unread, one far down with work to land.
            "many" -> cards.take(3) + List(3) { at ->
                card("run$at", MANY[at], BoardLane.Active, at * minute, "working").copy(working = true, startedAt = now - (at + 1) * 65_000)
            } + List(9) { at ->
                card("next$at", MANY[at + 3], BoardLane.Active, (20 + at) * minute).copy(standing = Standing.Scheduled, booked = Booked(at = now + 5 * 60 * minute, turn = false))
            } + List(60) { at ->
                val done = card("done$at", MANY[at % MANY.size], BoardLane.Finished, (4 + at * 17) * minute, if (at % 4 == 1) "idle" else "landed")
                when {
                    at == 40 -> done.copy(status = "ready", diffFiles = 3u, diffInsertions = 41u, diffDeletions = 9u)
                    at % 3 == 0 -> done.copy(unread = true, standing = Standing.New)
                    else -> done
                }
            }
            else -> cards
        }
        listOf(
            Event.Session(EventSessionInner(SessionState.SignedIn(SessionStateSignedInInner("preview@example.com", accountPicture())))),
            Event.Board(EventBoardInner(sandbox = "demo", cards = board)),
            Event.Sandboxes(EventSandboxesInner(sandboxes = sandboxes, open = "demo")),
            Event.Link(EventLinkInner(sandbox = "demo", state = link(intent.getStringExtra("link")))),
            Event.Counts(EventCountsInner(sandbox = "demo", counts = FixtureAsks.counted(board))),
            Event.Waiting(EventWaitingInner(sandboxes = waiting)),
            PreviewModels.usageEvent("demo", intent.getStringExtra("usage")),
        ).plus(PreviewModels.said("demo")).forEach(AppState::apply)
        PreviewFrame.page(intent.getStringExtra("page"), "demo", asleep = "sb2", away = "sb4")
        PreviewFrame.call(this, intent.getStringExtra("call"))
        FixtureAsks.board = board
        PreviewPage.say(this, intent, "demo")
        FixtureAsks.filed = if (intent.getStringExtra("page") == "first") emptyList() else listOf(card("x1", "Read the invoice exports", BoardLane.Finished, 20 * 24 * 60 * minute).copy(archived = true, archivedAt = now - 12 * 24 * 60 * minute))
        BoardAsks.source = FixtureAsks
        // The core's own first word on the watch of other sandboxes (signed out here: nothing waits) comes once the board
        // shows, after this fixture: what waits is said again past it.
        Handler(Looper.getMainLooper()).postDelayed({ AppState.apply(Event.Waiting(EventWaitingInner(sandboxes = waiting))) }, WAITING_AGAIN)
        // So does the core's word that a signed-out account has no sandboxes, whenever it says it: the fixture's again.
        PreviewStage.keep(Event.Sandboxes(EventSandboxesInner(sandboxes = sandboxes, open = "demo")))
        try {
            startActivity(forward())
        } catch (_: SecurityException) {
            // A share whose file this app was never let read (`am start --grant-read-uri-permission` cannot grant a
            // media URI): handed on without it, as a sender's own refusal would leave it.
            startActivity(forward().apply {
                clipData = null
                removeExtra(Intent.EXTRA_STREAM)
                flags = flags and Intent.FLAG_GRANT_READ_URI_PERMISSION.inv()
            })
        }
        finish()
    }

    // The app's own start, or what this preview was asked to open in it: the New agent sheet, or a share handed on with
    // its words, files (this app's to read already) and the app it came from. `--es picture <name>` shares a made-up
    // screenshot under that name through the app's own FileProvider, with `android.intent.extra.TEXT` and
    // `android.intent.extra.REFERRER_NAME` as a sender would give them: a staged picture for a screenshot of the sheet.
    private fun forward(): Intent {
        val app = Intent(this, MainActivity::class.java)
        when {
            intent.getStringExtra("picture") != null -> {
                app.action = Intent.ACTION_SEND
                app.type = "image/png"
                app.putExtra(Intent.EXTRA_STREAM, picture(intent.getStringExtra("picture").orEmpty()))
                intent.getStringExtra(Intent.EXTRA_TEXT)?.let { app.putExtra(Intent.EXTRA_TEXT, it) }
                intent.getStringExtra(Intent.EXTRA_REFERRER_NAME)?.let { app.putExtra(Intent.EXTRA_REFERRER_NAME, it) }
                app.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE -> {
                app.action = intent.action
                app.setDataAndType(intent.data, intent.type)
                intent.extras?.let(app::putExtras)
                app.clipData = intent.clipData
                if (!app.hasExtra(Intent.EXTRA_REFERRER_NAME)) referrer?.let { app.putExtra(Intent.EXTRA_REFERRER_NAME, it.toString()) }
            }
            intent.getBooleanExtra("dictate", false) -> app.action = NewAgent.ACTION_DICTATE
            intent.getStringExtra("fork") != null -> {
                val fork = ForkOf(intent.getStringExtra("fork").orEmpty(), 4u, ForkFiles.Now)
                return NewAgent.intent(this, intent.getStringExtra(Intent.EXTRA_TEXT), fork)
            }
            intent.getStringExtra("fresh") != null -> return NewAgent.apart(this, "/code-review ",
                Fresh(intent.getStringExtra("fresh").orEmpty(), CheckKind.Review, afterTurn = true))
            intent.getBooleanExtra("newagent", false) -> app.action = NewAgent.ACTION
        }
        return app
    }

    // An uploaded logo as the platform keeps one, base64 bytes: a shop's bag on an orange ground, 256 px as a phone's
    // crop of a bigger picture would be.
    private fun logoPicture(): String {
        val bitmap = createBitmap(LOGO_SIDE, LOGO_SIDE)
        val canvas = Canvas(bitmap)
        canvas.drawColor(0xFFE8702A.toInt())
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
        canvas.drawRoundRect(64f, 96f, 192f, 208f, 16f, 16f, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 14f
        canvas.drawArc(96f, 56f, 160f, 136f, 180f, 180f, false, paint)
        val bytes = java.io.ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    }

    // The account's picture as the web's cropper saves one, 128 px: a head and shoulders on a dusk ground, so the avatar
    // reads as a photo rather than the glyph it falls back to.
    private fun accountPicture(): String {
        val side = AVATAR_SIDE.toFloat()
        val bitmap = createBitmap(AVATAR_SIDE, AVATAR_SIDE)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.shader = android.graphics.LinearGradient(0f, 0f, side, side, 0xFF3E6D8E.toInt(), 0xFF7A4E7E.toInt(), android.graphics.Shader.TileMode.CLAMP)
        canvas.drawRect(0f, 0f, side, side, paint)
        paint.shader = null
        paint.color = 0xFF2B2A33.toInt()
        canvas.drawOval(side * 0.14f, side * 0.66f, side * 0.86f, side * 1.3f, paint)
        paint.color = 0xFFE9B99A.toInt()
        canvas.drawOval(side * 0.33f, side * 0.2f, side * 0.67f, side * 0.62f, paint)
        paint.color = 0xFF3A2A22.toInt()
        canvas.drawArc(side * 0.31f, side * 0.15f, side * 0.69f, side * 0.5f, 180f, 180f, true, paint)
        val bytes = java.io.ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    }

    // A phone screenshot as the mock's thumbnail draws one: a pale page, three grey lines and one in the accent, written
    // where the composer's FileProvider serves from.
    private fun picture(name: String): android.net.Uri {
        val bitmap = createBitmap(PICTURE_W, PICTURE_H)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        listOf(0xFFE4E0DB, 0xFFE4E0DB, 0xFFF4C7A4, 0xFFE4E0DB).forEachIndexed { index, ink ->
            paint.color = ink.toInt()
            val top = 60f + index * 110f
            canvas.drawRoundRect(40f, top, PICTURE_W - 40f, top + if (index == 2) 90f else 40f, 12f, 12f, paint)
        }
        val file = File(cacheDir, "camera/${name.substringAfterLast('/').ifEmpty { "screenshot.png" }}").apply { parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return FileProvider.getUriForFile(this, "$packageName.files", file)
    }

    // What a sandbox would answer the New agent sheet; anything else goes to the core.
    private fun answer(request: Request): Outcome? = when (request) {
        Request.Seal -> Outcome.Seal(OutcomeSealInner(offered = true, startsPrivate = false))
        Request.SessionDefaults -> PreviewStage.defaults(mode)
        Request.Models -> Outcome.Models(OutcomeModelsInner(models()))
        is Request.PlacedOn -> Outcome.PlacedOn(OutcomePlacedOnInner("studio".takeIf { request.content.provider == "claude" }))
        Request.Runners -> Outcome.Runners(OutcomeRunnersInner(listOf(
            RunnerChoice(id = "z440", label = "z440", online = true, detail = "16 cores · idle"),
            RunnerChoice(id = "omen", label = "omen", online = false),
        )))
        is Request.StartElsewhere -> Outcome.StartElsewhere(OutcomeStartElsewhereInner(intent.getStringExtra("room")?.let { StartPlace(runner = "z440", name = "z440", byItself = it == "moved") }))
        is Request.Upload -> Outcome.Uploaded(OutcomeUploadedInner(".intentic/uploads/${request.content.name}"))
        is Request.Draft -> Outcome.Draft(OutcomeDraftInner(drafts[request.content.agent] ?: DraftWords("", emptyList())))
        is Request.KeepDraft -> Outcome.Done.also {
            drafts[request.content.agent] = request.content.words
            request.content.agent.let { agent -> if (agent == null) PreviewModels.held(request.content.words) else PreviewModels.change(agent, request.content.words) }
        }
        is Request.ParkDraft -> Outcome.Done.also {
            drafts.remove(null)
            PreviewModels.park(request.content.words)
        }
        is Request.TakeDraft -> Outcome.Draft(OutcomeDraftInner(PreviewModels.take(request.content.agent).also { drafts[null] = it }))
        // A tile or a pinned shortcut can switch to another fixture even though the core is signed out.
        is Request.OpenSandbox -> Outcome.Done.also {
            val id = request.content.sandbox
            Handler(Looper.getMainLooper()).post {
                val state = AppState.snapshot
                if (state.sandboxes.any { it.id == id && !it.unfinished }) {
                    AppState.apply(Event.Board(EventBoardInner(sandbox = id, cards = state.boards[id].orEmpty())))
                    AppState.apply(Event.Sandboxes(EventSandboxesInner(sandboxes = state.sandboxes, open = id)))
                }
            }
        }
        is Request.OpenConversation -> if (opened > 0) Outcome.Done.also { fixture(request.content.agent) } else null
        Request.ArchivedAgents -> Outcome.Cards(OutcomeCardsInner(FixtureAsks.filed))
        Request.PurgeArchive -> Outcome.Done.also { FixtureAsks.filed = emptyList() }
        is Request.Archive -> Outcome.Done.also { FixtureAsks.file(request.content.agents) }
        is Request.Restore -> Outcome.Done.also { FixtureAsks.unfile(request.content.agents) }
        is Request.SearchAgents -> Outcome.AgentHits(OutcomeAgentHitsInner(FixtureAsks.said(request.content.query, request.content.matchCase), indexing = false))
        is Request.Continue -> Outcome.Done.also { FixtureAsks.work(request.content.agent) }
        is Request.Send -> if (request.content.agent == null) started(request.content.text) else null
        else -> null
    }

    private fun fixture(agent: String) {
        val json = assets.open(FIXTURE).use { it.readBytes().decodeToString() }
        Calls.send(Request.OpenFixture(RequestOpenFixtureInner(agent = agent, json = json, rows = opened.toUInt(), streamMs = 0u, streamDelayMs = 0u)))
    }

    // The core's card for a conversation this phone just started, at the top of Active, titled from its first words.
    private fun started(text: String): Outcome {
        val now = System.currentTimeMillis().toDouble()
        val id = UUID.randomUUID().toString()
        val title = text.trim().split(Regex("\\s+")).take(TITLE_WORDS).joinToString(" ").trimEnd('.', ',', ':')
        val card = BoardCard(
            id = id, title = title, lane = BoardLane.Active, status = "running", working = true, unread = false, updatedAt = now,
            familyCalls = 0u, failureOwn = false, ring = Ring(segments = 1u, filled = 0u, active = 1u, asking = false, seal = RingSeal.Open),
            startedAt = now, answeredAt = now, calls = false, archived = false, canArchive = false, clearable = false, familyGoing = false,
            watching = false, reactions = emptyList(), startedHere = now,
        )
        val sandbox = AppState.snapshot.open ?: "demo"
        AppState.apply(Event.Board(EventBoardInner(sandbox = sandbox, cards = listOf(card) + AppState.snapshot.boards[sandbox].orEmpty())))
        return Outcome.Sent(OutcomeSentInner(agent = id, queued = false))
    }

    // `--es link passkey` or `addPasskey`: the banner of a sandbox that wants one; `lost`, a link that is down; anything
    // else, a live one with no banner, as the approved mock draws the board.
    private fun link(asked: String?): LinkState = when (asked) {
        "passkey" -> LinkState.PasskeyRequired(LinkStatePasskeyRequiredInner(enrolled = true))
        "addPasskey" -> LinkState.PasskeyRequired(LinkStatePasskeyRequiredInner(enrolled = false))
        "lost" -> LinkState.Reconnecting(LinkStateReconnectingInner(retryInMs = 4_000u))
        else -> LinkState.Live
    }

    private companion object {
        const val WAITING_AGAIN = 2_000L
        /** What a shop's agents were asked over a day, for `--es cards many`. */
        val MANY = listOf(
            "Add Stripe webhooks for refunds", "Move the cart to server actions", "Profile the slow category page",
            "Refresh the staging data", "Weekly dependency update", "Write the changelog for 2.14", "Audit image alt texts",
            "Rebuild the search index", "Check broken links on the blog", "Translate the checkout into Polish",
            "Compare shipping providers' rates", "Tidy unused feature flags", "Fix rounding in the VAT line",
            "Show stock on the product card", "Explain the spike in 502s last night", "Let guests save a wishlist before they sign up",
            "Sort reviews by most helpful", "Drop the old coupon table", "Make the order e-mail readable in dark mode",
            "Cache the exchange rates", "Fix the flaky upload test",
        )
        const val PICTURE_W = 540
        const val LOGO_SIDE = 256
        // A throwing star, a lit half and a shaded one to each blade, its colours in a style that has others for a light page.
        val LOGO_DRAWING = SandboxLogo.Drawing(SandboxLogoDrawingInner("""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
            <style>.lit { fill: #ffab63; } .shade { fill: #ea6a1c; }
                @media (prefers-color-scheme: light) { .lit { fill: #f2802f; } .shade { fill: #b8460f; } }</style>
            <path class="lit" d="M13.7 13.7L9.3 9.3L16 1V12.8A3.2 3.2 0 0 0 13.7 13.7ZM18.3 13.7L22.7 9.3L31 16H19.2A3.2 3.2 0 0 0 18.3 13.7ZM18.3 18.3L22.7 22.7L16 31V19.2A3.2 3.2 0 0 0 18.3 18.3ZM13.7 18.3L9.3 22.7L1 16H12.8A3.2 3.2 0 0 0 13.7 18.3Z"/>
            <path class="shade" d="M16 12.8V1Q18.9 11.9 22.7 9.3L18.3 13.7A3.2 3.2 0 0 0 16 12.8ZM19.2 16H31Q20.1 18.9 22.7 22.7L18.3 18.3A3.2 3.2 0 0 0 19.2 16ZM16 19.2V31Q13.1 20.1 9.3 22.7L13.7 18.3A3.2 3.2 0 0 0 16 19.2ZM12.8 16H1Q11.9 13.1 9.3 9.3L13.7 13.7A3.2 3.2 0 0 0 12.8 16Z"/>
        </svg>"""))
        const val AVATAR_SIDE = 128
        const val PICTURE_H = 1140
        const val TITLE_WORDS = 7
        var unconnected = false
        var mode: String? = null
        /** The rows a pressed card's conversation opens with; 0 leaves it to the signed-out core, which has none. */
        var opened = 0
        fun models(): List<ModelProvider> = PreviewModels.PROVIDERS.let { all -> if (unconnected) all.map { it.copy(runnable = false) } else all }
        val drafts = HashMap<String?, DraftWords>()
        const val DELETED = 4
    }
}

/**
 * What the preview board's waiting cards ask, whole (as `PendingAsks` reads it) and compact (as `BoardCard.ask` carries
 * it), and an answer's effect: the ask is gone and its card back at work in Active, as the core would say it.
 */
object FixtureAsks : AskSource {
    class Waiting(val board: BoardAsk?, val whole: List<AskCard>)

    var board: List<BoardCard> = emptyList()

    /** The bar's counts but Agents, which [counted] works out from the board. */
    var counts: BarCounts? = null

    /**
     * The counts with Agents as the core counts it (`count_board`, counts.rs): the Attention lane's own cards, a rider
     * counted through its host, none archived or only just started here. The fixture holds no automation wakes.
     */
    fun counted(cards: List<BoardCard>): BarCounts {
        val attention = cards.count { it.lane == BoardLane.Attention && !it.archived && it.host == null && it.startedHere == null }
        return requireNotNull(counts).copy(agents = attention.toUInt())
    }

    private fun option(label: String, description: String, recommended: Boolean = false) =
        CardOption(label = if (recommended) "$label (Recommended)" else label, description = description, shown = label, recommended = recommended)

    private fun row(kind: CardRowKind, request: String, questions: List<CardQuestion> = emptyList(), always: String? = null) =
        CardRow(kind = kind, requestId = request, pending = true, questions = questions, alwaysLabel = always)

    private val checkout = CardQuestion(
        question = "Which checkout should annual plans use?",
        multiSelect = false,
        options = listOf(
            option("Hosted page", "Stripe hosts the page and the card form.", recommended = true),
            option("Embedded form", "Stays on our page; we own the form."),
        ),
    )
    private val naming = listOf(
        CardQuestion(
            question = "What should the billing module be called?",
            header = "Name",
            multiSelect = false,
            options = listOf(
                option("billing (matches the route)", "The folder, the route and the table prefix agree.", recommended = true),
                option("payments (what Stripe calls it)", "Reads as Stripe's own word in the code."),
                option("subscriptions (the plans only)", "Narrower: one-off charges live elsewhere."),
            ),
        ),
        CardQuestion(
            question = "Move the old invoices too?",
            header = "Invoices",
            multiSelect = false,
            options = listOf(option("Yes", "One module for everything billed."), option("No", "Leave them where they are for now.")),
        ),
    )
    private val plan = listOf(
        "Add `deletedAt` to the users table",
        "Filter deleted users out of every query",
        "Restore button on the admin page",
    )

    private val all: Map<String, Waiting> = mapOf(
        "q1" to Waiting(
            BoardAsk(kind = CardRowKind.Question, requestId = "q1-ask", title = checkout.question, options = checkout.options, inline = true, steps = emptyList()),
            listOf(AskCard(index = 0u, card = row(CardRowKind.Question, "q1-ask", listOf(checkout)), label = checkout.question, alwaysAsks = false)),
        ),
        "p1" to Waiting(
            BoardAsk(kind = CardRowKind.Plan, requestId = "p1-ask", title = "Soft deletes for users", options = emptyList(), inline = false, steps = plan),
            listOf(
                AskCard(
                    index = 0u,
                    card = row(CardRowKind.Plan, "p1-ask"),
                    label = "Soft deletes for users",
                    body = plan.mapIndexed { index, step -> "${index + 1}. ${step.replace("`", "")}" }.joinToString("\n") +
                        "\n\nThe users table keeps every row; a deleted one carries the moment it was deleted. Every query the app " +
                        "runs on users gains the filter in one place, the repository's base query, so no screen can forget it. " +
                        "The admin page lists deleted users under their own tab, each with Restore.\n\nTests: a deleted user " +
                        "cannot sign in, does not show in search, and comes back whole after Restore.",
                    alwaysAsks = false,
                ),
            ),
        ),
        "m1" to Waiting(
            BoardAsk(
                kind = CardRowKind.Permission, requestId = "m1-ask", title = "Run a shell command", options = emptyList(), inline = false, steps = emptyList(),
                program = "pnpm --filter @acme/db migrate --env staging && pnpm --filter @acme/db seed",
            ),
            listOf(
                AskCard(
                    index = 0u,
                    card = row(CardRowKind.Permission, "m1-ask", always = "pnpm --filter @acme/db *"),
                    label = "Run a shell command",
                    body = "Applies the two pending migrations to the staging database.",
                    program = "pnpm --filter @acme/db migrate --env staging && pnpm --filter @acme/db seed",
                    alwaysAsks = false,
                ),
            ),
        ),
        "n1" to Waiting(
            BoardAsk(kind = CardRowKind.Question, requestId = "n1-ask", title = naming[0].question, options = naming[0].options, inline = false, steps = emptyList()),
            listOf(AskCard(index = 0u, card = row(CardRowKind.Question, "n1-ask", naming), label = naming[0].question, alwaysAsks = false)),
        ),
        "o1" to Waiting(
            null,
            listOf(
                AskCard(
                    index = 0u,
                    card = row(CardRowKind.CapabilityOffer, "o1-ask"),
                    label = "Use the Stripe test account",
                    body = "Checkout runs end to end against Stripe's test mode.",
                    alwaysAsks = false,
                ),
            ),
        ),
    )

    // What still waits, by agent: every fixture ask again each time the preview opens.
    private var asks = HashMap<String, Waiting>()

    fun reset(): Map<String, Waiting> {
        asks = HashMap(all)
        return all
    }

    private val main = Handler(Looper.getMainLooper())

    override fun pending(agent: String, done: (OutcomeAsksInner?) -> Unit) {
        val whole = asks[agent]?.whole.orEmpty()
        // A daemon's read takes a moment.
        main.postDelayed({ done(OutcomeAsksInner(whole, secrets = true)) }, READ_MS)
    }

    override fun answer(answer: CardAnswer, done: (failed: OutcomeFailedInner?) -> Unit) {
        val request = when (answer) {
            is CardAnswer.Plan -> answer.content.requestId
            is CardAnswer.Question -> answer.content.requestId
            is CardAnswer.Permission -> answer.content.requestId
            is CardAnswer.Help -> answer.content.requestId
            is CardAnswer.Offer -> answer.content.requestId
            is CardAnswer.Page -> answer.content.requestId
        }
        val agent = asks.entries.firstOrNull { (_, waiting) -> waiting.whole.any { it.card.requestId == request } }?.key
        main.postDelayed({
            done(null)
            if (agent == null) return@postDelayed
            asks.remove(agent)
            work(agent)
        }, ANSWER_MS)
    }

    /** Answered or continued: back at work, in Active, on what it does next. */
    fun work(agent: String) = say(
        board.map { card ->
            if (card.id != agent) {
                card
            } else {
                card.copy(
                    ask = null, standing = null, failure = null, continues = null, lane = BoardLane.Active, status = "working", working = true,
                    startedAt = System.currentTimeMillis().toDouble(), activity = "Edit src/billing/plans.ts",
                )
            }
        },
    )

    /** The archive, newest filed first. */
    var filed: List<BoardCard> = emptyList()

    fun file(agents: List<String>) {
        val now = System.currentTimeMillis().toDouble()
        filed = board.filter { it.id in agents }.map { it.copy(archived = true, archivedAt = now, ask = null) } + filed
        say(board.filter { it.id !in agents })
    }

    fun unfile(agents: List<String>) {
        val back = filed.filter { it.id in agents }.map { it.copy(archived = false, archivedAt = null) }
        filed = filed.filter { it.id !in agents }
        say(board + back)
    }

    /** What a chat said that the daemon would quote for [query], by agent. */
    fun said(query: String, matchCase: Boolean): List<AgentHit> {
        val words = SearchWords(query, matchCase)
        return SAID.filterValues(words::found).entries.mapIndexed { at, (agent, line) -> AgentHit(agent, line, by_user = at % 2 == 0, more = if (at == 0) 3u else null) }
    }

    private val SAID = mapOf(
        "n1" to "…the invoices table is billing's too, so the module takes its name from the route and the old invoices move with it, or they stay where they are for now",
        "x1" to "Each export is one CSV per month; the invoices of 2024 were written by the old job and miss the tax column.",
    )

    private fun say(cards: List<BoardCard>) {
        board = cards
        AppState.apply(Event.Board(EventBoardInner(sandbox = "demo", cards = cards)))
        // The core says the counts again with every board.
        AppState.apply(Event.Counts(EventCountsInner(sandbox = "demo", counts = counted(cards))))
    }

    private const val READ_MS = 120L
    private const val ANSWER_MS = 150L
}
