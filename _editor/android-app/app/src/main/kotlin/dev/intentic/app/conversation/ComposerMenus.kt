package dev.intentic.app.conversation

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.text.format.DateFormat
import android.text.TextUtils
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BranchChoice
import dev.intentic.app.core.Calls
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestPickInner
import dev.intentic.app.core.RequestPlacedOnInner
import dev.intentic.app.core.RequestStartElsewhereInner
import dev.intentic.app.core.RequestWaitTargetsInner
import dev.intentic.app.core.RoleChoice
import dev.intentic.app.core.RunnerChoice
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.StartBranch
import dev.intentic.app.core.WaitLands
import dev.intentic.app.core.WaitTarget
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.Ui
import dev.intentic.app.ui.showOverSandbox
import dev.intentic.app.usage.AllowanceWords
import dev.intentic.app.usage.Allowances
import dev.intentic.app.usage.Reset
import dev.intentic.app.usage.Resets
import dev.intentic.app.web.WebActivity
import java.util.Calendar

/**
 * The sheets the composer opens, one per choice, each the phone form of a web menu: the model picker
 * ([ModelPicker]), effort (`ComposerEffort.vue`), More (`ComposerMoreMenu.vue`) and what it holds, who reads a
 * new conversation (`SealChoice.vue`), and Send later (`ComposerSendLater.vue`). Each writes into [picks] and
 * calls [changed], which redraws the composer's row.
 */
class ComposerMenus(private val activity: ComponentActivity, private val ui: Ui, private val picks: Picks, private val changed: () -> Unit) {
    /** The agent the screen shows, null for a new one: no agent is a start or a wait for itself. */
    var agent: String? = null

    /** What the conversation goes on by its card: what the picker ticks and the rungs light before anything is picked here. */
    var runs = Runs()

    /** A turn is under way: it finishes on what it started with, and a pick is for the message after it. */
    var live = false

    /** The message is a fork's first ([Picks.land]). */
    var fork = false

    /**
     * How the open sandbox lands work nobody answered for. Null until it has said, and for a reader who may not land here,
     * whose answer it would not take: the choice is not offered then, rather than shown as a guess.
     */
    var landing: Landing? = null
        private set

    private val memory = PickMemory(activity)
    private val ages = AgeText(activity)
    private var modelsFailed: String? = null
    // A pick is on its way to the sandbox.
    private var telling = false
    private val runnerLabels = HashMap<String, String>()
    /** Where a new agent starts while this computer is busy. */
    val room = RoomElsewhere(picks)
    private var roomFor: Pair<String, String?>? = null
    private var runnersRead: List<RunnerChoice>? = null
    private var runnersOf: String? = null
    private val roleLabels = HashMap<String, String>()

    /** Reads the model list; the composer asks once it opens, so the pill names the model before the picker is opened. */
    fun loadModels(then: () -> Unit = {}) {
        Calls.send(Request.Models) { outcome ->
            when (outcome) {
                is Outcome.Models -> {
                    Catalog.providers = outcome.content.providers
                    modelsFailed = null
                }
                is Outcome.Failed -> modelsFailed = outcome.content.message
                else -> Unit
            }
            then()
        }
    }

    /** Reads [landing] again: its rules can have been switched on the web since. [then] once it is known. */
    fun loadLanding(then: () -> Unit) {
        val asked = AppState.snapshot
        if (!SandboxSheet.atLeast(asked.openSandbox?.role, "maintainer")) {
            landing = null
            return then()
        }
        Calls.send(Request.SessionDefaults) { outcome ->
            // Another sandbox opened meanwhile is asked for itself.
            if (outcome !is Outcome.SessionDefaults || AppState.snapshot.open != asked.open) return@send
            // One that would not say this time leaves what it said before.
            landing = Landing(outcome.content.landsByDefault ?: return@send)
            then()
        }
    }

    /** Another sandbox is open: what the last one answered is nothing of this one's. */
    fun forgetLanding() {
        landing = null
    }

    /** Whether a new agent had better start on another computer, asked as one is about to be written: it measures them all. */
    fun askRoom() {
        val sandbox = AppState.snapshot.open
        val on = going()
        roomFor = on
        Calls.send(Request.StartElsewhere(RequestStartElsewhereInner(on.first, on.second))) { outcome ->
            if (outcome !is Outcome.StartElsewhere || AppState.snapshot.open != sandbox || roomFor != on) return@send
            outcome.content.place?.let { runnerLabels.putIfAbsent(it.runner, it.name) }
            room.heard(outcome.content.place)
            changed()
        }
    }

    /** That agent is sent or set aside. */
    fun roomOver() {
        roomFor = null
        room.over()
    }

    /** Another sandbox is open under the agent being written, with computers of its own. */
    fun roomAgain() {
        val writing = roomFor != null
        roomOver()
        if (writing) askRoom()
    }

    private fun going() = current().first to picks.loop

    /** The provider and model the next message goes on: those picked, else what the conversation runs, else the default. */
    fun current(): Pair<String, String?> = picks.goesOn(runs)

    /**
     * The effort tiers the next message's model takes, weakest first (`effortsFor`): its own row's, else its sign-in's
     * ladder; none for an installed agent or an endpoint no vendor owns, nor before the list has been read.
     */
    fun efforts(): List<String> {
        val (provider, model) = current()
        return Catalog.model(provider, model)?.efforts?.takeIf { it.isNotEmpty() } ?: Catalog.provider(provider)?.ladder.orEmpty()
    }

    /** The tier the next message runs at, one of [efforts] ([Picks.effortInForce]); [opening] before its first message. */
    fun effortInForce(opening: Boolean): String? = picks.effortInForce(efforts(), runs.effort, opening)

    // ---- Model and effort.

    /** The model picker ([ModelPicker]); [opening] while the conversation has had no message, whose model Auto can pick. */
    fun model(opening: Boolean) = ModelPicker(activity, ui, Picking(opening)).show()

    private inner class Picking(override val opening: Boolean) : PickerHost {
        override val picks get() = this@ComposerMenus.picks
        override val running get() = runs.turn
        override val live get() = this@ComposerMenus.live

        override fun current() = this@ComposerMenus.current()

        override fun paidBy() = picks.paidBy(runs)

        override fun place(provider: String, model: String?, then: (account: String?) -> Unit) =
            Calls.send(Request.PlacedOn(RequestPlacedOnInner(provider, model))) { outcome ->
                if (outcome is Outcome.PlacedOn) then(outcome.content.account)
            }

        override fun kept() = memory.here(AppState.snapshot.open) ?: memory.anywhere()

        override fun load(then: (failed: String?) -> Unit) = loadModels {
            then(modelsFailed)
            changed()
        }

        override fun picked() = this@ComposerMenus.picked()

        override val runs get() = this@ComposerMenus.runs

        override fun tier() = effortInForce(opening)

        override fun connect() = this@ComposerMenus.connect()
    }

    /** What is picked now was picked by the reader's own hand: it is kept for the agents to come. */
    fun picked() {
        memory.keep(AppState.snapshot.open, picks)
        // Another provider's sign-in may not go where this one's does.
        if (roomFor != null && roomFor != going()) askRoom()
        tell()
        changed()
    }

    /**
     * What is picked is the conversation's at once, not its next message's (the web's `PickTeller`): what waits in it, and a
     * turn it starts by itself, go there too. Taken, its card says it ([runs]), and so does every other window's; refused, it
     * stays here and goes with the next message.
     */
    private fun tell() {
        val agent = agent ?: return
        val told = picks.told(runs)
        if (telling || told == null) return
        val asked = picks.copy()
        telling = true
        Calls.send(Request.Pick(RequestPickInner(agent, told))) { outcome ->
            telling = false
            when {
                this.agent != agent -> Unit
                // Picked again meanwhile: told once more, as it stands now.
                picks != asked -> tell()
                outcome !is Outcome.Failed -> {
                    picks.given()
                    changed()
                }
            }
        }
    }

    /** What a new agent starts on in the open sandbox, before anything is picked for it ([StartingModel]). */
    fun starting(): Picks? {
        val snapshot = AppState.snapshot
        // The reader's own agents, not the ones those started on models of their choosing.
        val running = snapshot.board.orEmpty().filter { it.host == null && it.parent == null }.sortedByDescending { it.updatedAt }.mapNotNull { it.model }
        return StartingModel.of(Catalog.providers, memory.here(snapshot.open), memory.anywhere(), running)
    }

    /** The sandbox's own page where a model is connected, the web's; the list is read again when the app is back from it. */
    fun connect() = WebActivity.open(activity, WebActivity.onSandbox("/sandbox/models", AppState.snapshot.open), words(R.string.shared_models))

    // Said over the choices while a turn runs: what is picked reaches the next message, not the one being worked on.
    private fun keeps(sheet: PickSheet) {
        if (!live) return
        val label = Catalog.model(null, runs.turn)?.label
        sheet.note(if (label == null) words(R.string.chat_chat_model_picker_turn_keeps_its_model) else words(R.string.chat_chat_model_picker_turn_keeps_model, label))
    }

    /**
     * The effort sheet: the model's tiers, the one the next message runs at ticked, as the rungs light it and as the web's
     * sheet ticks its selection's effort (`EffortMeter.vue`), which is never unset: on a new agent the starting tier,
     * Extra high. "Default" stands only for a model whose ladder is not known yet.
     */
    fun effort(opening: Boolean) {
        PickSheet(activity, ui, words(R.string.chat_words_reasoning_effort)).fill { sheet ->
            val levels = efforts()
            val inForce = effortInForce(opening)
            keeps(sheet)
            if (levels.isEmpty()) {
                sheet.row(defaultEffort(), checked = true) { sheet.dismiss() }
            }
            levels.forEachIndexed { at, level ->
                val rungs = ComposerRungs(ui).apply { show(levels.size, at) }.asInk().apply {
                    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                        marginStart = -ui.dp(ComposerRungs.SIDE)
                        marginEnd = ui.dp(8)
                    }
                }
                sheet.row(effortLabel(level), checked = inForce == level, lead = rungs) {
                    picks.tier(level)
                    if (opening) {
                        picked()
                    } else {
                        tell()
                        changed()
                    }
                    sheet.dismiss()
                }
            }
        }.show()
    }

    /** A tier's name in the reader's language (`effortScale.ts` EFFORT_LABELS); one this build has never heard of keeps its id. */
    fun effortLabel(level: String): String =
        when (level) {
            "minimal" -> words(R.string.chat_effort_scale_minimal)
            "low" -> words(R.string.chat_effort_scale_low)
            "medium" -> words(R.string.chat_effort_scale_medium)
            "high" -> words(R.string.chat_effort_scale_high)
            "xhigh" -> words(R.string.chat_effort_scale_xhigh)
            "max" -> words(R.string.chat_effort_scale_max)
            "ultra" -> words(R.string.chat_effort_scale_ultra)
            else -> level
        }

    fun defaultEffort(): String = words(R.string.chat_picker_run_settings_default_effort).replaceFirstChar { it.titlecase() }

    // ---- More and what it holds.

    /** The settings More lists: those at their defaults, but the ones the composer shows [elsewhere]. */
    fun waiting(opening: Boolean, elsewhere: Set<Control>): List<Control> = picks.overflow(opening, landing != null, vocabulary.plain) - elsewhere

    /**
     * The settings at their defaults but those the composer shows [elsewhere], and with something to send, when it goes
     * ([later], as holding Send), or that it does not go yet ([draft]); [dictate] while its press is another's.
     */
    fun more(opening: Boolean, later: ((Later) -> Unit)?, draft: (() -> Unit)?, dictate: (() -> Unit)?, elsewhere: Set<Control>) {
        PickSheet(activity, ui, words(R.string.chat_chat_pane_message)).fill { sheet ->
            draft?.let {
                sheet.row(words(R.string.chat_drafts_keep), icon = R.drawable.ic_board_pencil) {
                    sheet.dismiss()
                    it()
                }
            }
            dictate?.let {
                sheet.row(words(R.string.chat_composer_voice_dictate), icon = R.drawable.ic_mic) {
                    sheet.dismiss()
                    it()
                }
            }
            later?.let { book ->
                sheet.row(words(R.string.chat_send_later_title), icon = R.drawable.ic_clock) {
                    sheet.dismiss()
                    this.later(opening, book = book)
                }
            }
            waiting(opening, elsewhere).forEach { control ->
                // Its name is the question, so the answer is yes or no: a hands-off sandbox asks it the other way round.
                val value = if (control == Control.LAND) words(if (lands != vocabulary.plain) R.string.chat_composer_more_on else R.string.chat_composer_more_off) else value(control)
                sheet.row(title(control), icon = icon(control), value = value) {
                    sheet.dismiss()
                    open(control)
                }
            }
        }.show()
    }

    fun open(control: Control) =
        when (control) {
            Control.PLACEMENT -> placement()
            Control.START -> start()
            Control.ROLE -> role()
            Control.LAND -> land()
        }

    fun title(control: Control): String =
        words(
            when (control) {
                Control.PLACEMENT -> R.string.chat_words_where_runs
                Control.START -> R.string.chat_composer_more_start_from
                Control.ROLE -> R.string.chat_words_acts
                Control.LAND -> if (vocabulary.plain) R.string.chat_composer_more_plain_keep_separate else R.string.chat_composer_more_land_when_done
            },
        )

    fun icon(control: Control): Int =
        when (control) {
            Control.PLACEMENT -> R.drawable.ic_desktop
            Control.START -> R.drawable.ic_branch
            Control.ROLE -> R.drawable.ic_users
            Control.LAND -> if (vocabulary.plain) R.drawable.ic_branch else R.drawable.ic_land
        }

    /** What [control] is set to, as its chip says it. */
    fun value(control: Control): String =
        when (control) {
            Control.PLACEMENT -> picks.runner?.let { runnerLabels[it] ?: it } ?: words(R.string.chat_composer_quick_pick_here)
            Control.START -> picks.fromBranch?.branch ?: picks.fromCopy?.let(::cardTitle) ?: words(R.string.workspace_workspace_scope_chip_main_line)
            Control.ROLE -> when (val role = picks.actsAs) {
                null -> words(R.string.sandbox_built_in_roles_full_access)
                Picks.NO_ACCOUNTS -> words(R.string.sandbox_built_in_roles_no_accounts)
                else -> roleLabels[role] ?: role
            }
            Control.LAND -> landWords(R.string.chat_chat_pane_lands_when_done, R.string.chat_chat_pane_holds_on_branch)
        }

    /** Whether the first message's work lands by itself, as the composer shows it. */
    val lands: Boolean get() = landing?.let(picks::landsIn) == true

    /** How the work lands, as the "@" list says it beside the control's name (`composerQuickPick.ts`). */
    fun landsSaid(): String = landWords(R.string.chat_composer_quick_pick_land_on, R.string.chat_composer_quick_pick_land_off)

    // [on] or [off], or the plain words a hands-off sandbox says for either wherever it says them (`vocabulary.ts`).
    private fun landWords(on: Int, off: Int): String =
        words(
            when {
                !vocabulary.plain -> if (lands) on else off
                lands -> R.string.chat_composer_quick_pick_plain_goes_in_itself
                else -> R.string.agents_agent_status_kept_separate
            },
        )

    // Where an agent runs, read from the message that opens it. The New agent sheet's "where" (redesign area 6) lists the
    // account's [sandboxes] first when there are several, each by the logo the board's switcher knows it by: [pickSandbox]
    // opens one. One whose setup is unfinished has nothing to run an agent on. The computers the open one can run it on
    // follow under a heading of their own, and only when there are any: with none, the sandbox is the whole answer.
    fun placement(sandboxes: List<SandboxRow> = emptyList(), open: String? = null, pickSandbox: ((SandboxRow) -> Unit)? = null) {
        val sandbox = open ?: AppState.snapshot.open
        // Those read last are listed at once: the sheet grows upward, and a list that came late moved its rows from under a thumb.
        var runners = runnersRead.takeIf { runnersOf == sandbox }
        var failed: String? = null
        val ready = sandboxes.filter { !it.unfinished || it.id == open }
        val menu = PickSheet(activity, ui, words(R.string.chat_words_where_runs)).fill { sheet ->
            if (pickSandbox != null && ready.size > 1) {
                ready.forEach { row ->
                    val logo = sandboxLogo(ui, row.name, row.logo, SANDBOX_LOGO).apply {
                        (layoutParams as LinearLayout.LayoutParams).marginEnd = ui.dp(12)
                    }
                    val asleep = words(R.string.sandbox_sandbox_switcher_asleep_short).takeIf { row.asleep && row.id != open }
                    sheet.row(row.name, value = asleep, checked = row.id == open, lead = logo) {
                        sheet.dismiss()
                        if (row.id != open) pickSandbox(row)
                    }
                }
                if (failed == null && runners.isNullOrEmpty()) return@fill
                sheet.section(words(R.string.sandbox_sandbox_overview_runs_on))
            }
            sheet.row(words(R.string.shared_this_sandbox), icon = R.drawable.ic_desktop, checked = picks.runner == null) {
                room.put(null)
                changed()
                sheet.dismiss()
            }
            val listed = runners
            when {
                failed != null -> sheet.note(failed.orEmpty(), danger = true)
                listed == null -> Unit
                listed.isEmpty() -> sheet.note(words(R.string.chat_chat_placement_menu_no_runners_yet_add))
                else -> listed.forEach { runner ->
                    val note = if (runner.online) runner.detail ?: words(R.string.chat_chat_placement_menu_runner_ready) else words(R.string.chat_chat_placement_menu_runner_offline)
                    sheet.row(runner.label, note, R.drawable.ic_desktop, checked = picks.runner == runner.id, enabled = runner.online) {
                        room.put(runner.id)
                        changed()
                        sheet.dismiss()
                    }
                }
            }
        }
        menu.show()
        Calls.send(Request.Runners) { outcome ->
            when (outcome) {
                is Outcome.Runners -> {
                    if (outcome.content.runners == runners) return@send
                    runners = outcome.content.runners
                    runnersRead = runners
                    runnersOf = sandbox
                    outcome.content.runners.forEach { runnerLabels[it.id] = it.label }
                }
                is Outcome.Failed -> failed = outcome.content.message
                else -> Unit
            }
            menu.refill()
        }
    }

    fun start() {
        var branches: List<BranchChoice> = emptyList()
        var mainLine: String? = null
        val menu = PickSheet(activity, ui, words(R.string.chat_composer_more_start_from)).searchable(words(R.string.workspace_workspace_scope_chip_find_copy))
        menu.fill { sheet ->
            val query = sheet.query
            val main = words(R.string.workspace_workspace_scope_chip_main_line)
            if (query.isEmpty() || main.lowercase().contains(query) || mainLine?.lowercase()?.contains(query) == true) {
                sheet.row(main, words(R.string.workspace_workspace_scope_chip_start_hint), R.drawable.ic_branch, value = mainLine, checked = !picks.set(Control.START)) {
                    picks.fromBranch = null
                    picks.fromCopy = null
                    changed()
                    sheet.dismiss()
                }
            }
            val shownBranches = branches
                .filterNot { it.repo == ROOT && it.branch == mainLine }
                .filter { query.isEmpty() || it.branch.lowercase().contains(query) || it.repo.lowercase().contains(query) }
            if (shownBranches.isNotEmpty()) sheet.section(words(R.string.workspace_workspace_scope_chip_branches))
            shownBranches.forEach { branch ->
                val start = StartBranch(branch.repo, branch.branch)
                sheet.row(branch.branch, branch.repo.takeIf { it != ROOT }, checked = picks.fromBranch == start) {
                    picks.fromBranch = start
                    picks.fromCopy = null
                    changed()
                    sheet.dismiss()
                }
            }
            val copies = cards().filter { query.isEmpty() || cardTitle(it.id).lowercase().contains(query) }
            if (copies.isNotEmpty()) sheet.section(words(vocabulary.agents))
            copies.forEach { card ->
                sheet.row(cardTitle(card.id), card.model, checked = picks.fromCopy == card.id) {
                    picks.fromCopy = card.id
                    picks.fromBranch = null
                    changed()
                    sheet.dismiss()
                }
            }
            if (query.isNotEmpty() && shownBranches.isEmpty() && copies.isEmpty()) sheet.note(words(R.string.workspace_workspace_scope_chip_no_copy_matches))
        }
        menu.show()
        Calls.send(Request.Branches) { outcome ->
            if (outcome is Outcome.Branches) {
                branches = outcome.content.branches
                mainLine = outcome.content.mainLine
                menu.refill()
            }
        }
    }

    fun role() {
        var roles: List<RoleChoice> = emptyList()
        val menu = PickSheet(activity, ui, words(R.string.chat_words_acts)).fill { sheet ->
            sheet.row(words(R.string.sandbox_built_in_roles_full_access), words(R.string.sandbox_built_in_roles_full_access_note), checked = picks.actsAs == null) {
                picks.actsAs = null
                changed()
                sheet.dismiss()
            }
            sheet.row(words(R.string.sandbox_built_in_roles_no_accounts), words(R.string.sandbox_built_in_roles_no_accounts_note), checked = picks.actsAs == Picks.NO_ACCOUNTS) {
                picks.actsAs = Picks.NO_ACCOUNTS
                changed()
                sheet.dismiss()
            }
            roles.filter { it.id != Picks.NO_ACCOUNTS && it.id != Picks.ALL_ACCOUNTS }.forEach { role ->
                sheet.row(role.label, role.accounts.joinToString(", ").ifEmpty { null }, checked = picks.actsAs == role.id) {
                    picks.actsAs = role.id
                    changed()
                    sheet.dismiss()
                }
            }
            // The roles are the sandbox's, set up on the web's own page for them.
            val manage = words(R.string.chat_words_manage_roles)
            sheet.row(manage, icon = R.drawable.ic_tune) {
                sheet.dismiss()
                WebActivity.open(activity, WebActivity.onSandbox("/sandbox/roles", AppState.snapshot.open), manage)
            }
        }
        menu.show()
        Calls.send(Request.Roles) { outcome ->
            if (outcome is Outcome.Roles) {
                roles = outcome.content.roles
                roles.forEach { roleLabels[it.id] = it.label }
                menu.refill()
            }
        }
    }

    fun land() {
        val landing = landing ?: return
        PickSheet(activity, ui, title(Control.LAND)).fill { sheet ->
            fun choice(on: Boolean, said: Int) =
                sheet.row(words(said), checked = picks.landsIn(landing) == on) {
                    picks.land(on, landing, fork)
                    changed()
                    sheet.dismiss()
                }
            if (vocabulary.plain) {
                choice(true, R.string.chat_composer_quick_pick_plain_goes_in_itself)
                choice(false, R.string.agents_agent_status_kept_separate)
            } else {
                choice(true, R.string.chat_composer_more_on)
                choice(false, R.string.chat_composer_more_off)
            }
        }.show()
    }

    /** Who reads a new conversation: everyone who sees this part of the workspace, or only its author and those added. */
    fun seal(startsPrivate: Boolean) {
        PickSheet(activity, ui, words(R.string.chat_seal_who)).fill { sheet ->
            val private = picks.private ?: startsPrivate
            sheet.row(words(R.string.chat_seal_shared), words(R.string.chat_seal_shared_hint), R.drawable.ic_unlock, checked = !private) {
                picks.private = false
                changed()
                sheet.dismiss()
            }
            sheet.row(words(R.string.chat_seal_private), words(R.string.chat_seal_private_hint), R.drawable.ic_lock, checked = private) {
                picks.private = true
                changed()
                sheet.dismiss()
            }
        }.show()
    }

    // ---- Send later.

    /**
     * When a booked message goes: at [at] (epoch milliseconds), which with [reopen] is when the spent allowance it would go
     * on is back, or once agent [after]'s work lands.
     */
    data class Later(val at: Long? = null, val after: String? = null, val reopen: Boolean = false)

    /** The account the next message spends, as it was last read; null where nothing says which. */
    private fun spends(opening: Boolean): AccountUsage? {
        if (opening && picks.auto) return null
        val provider = AppState.snapshot.usage.firstOrNull { it.id == current().first } ?: return null
        val paidBy = picks.paidBy(runs)
        return provider.accounts.firstOrNull { it.id == paidBy } ?: Allowances.serving(provider)
    }

    private fun spending(): ModelChoice? = current().let { (provider, model) -> Catalog.model(provider, model) }

    /** When something goes, as its lines say it. */
    fun clock(at: Long): String = ages.clock(at, System.currentTimeMillis())

    /** What is in the way of the next message going now; null for nothing, or nothing known. */
    fun standing(opening: Boolean): SendStanding? =
        if (opening && picks.auto) null else SendStanding.of(Catalog.provider(current().first), spends(opening), spending(), System.currentTimeMillis())

    /** The ways the next message can go on, each with how much it reads. */
    fun starts(next: NextStarts, picked: () -> Unit) {
        val says = next.says ?: return
        PickSheet(activity, ui, words(R.string.chat_next_message_title)).fill { sheet ->
            says.ways.forEach { start ->
                sheet.row(
                    words(NextStarts.label(start.way)),
                    note = NextStarts.note(activity, start),
                    icon = NextStarts.icon(start.way),
                    // A maker's words have no tokens in them.
                    value = start.tokens?.takeUnless { AppState.snapshot.words.plain }?.let { NextStarts.size(activity, it) },
                    checked = start.way == (next.asked ?: says.suggested),
                ) {
                    sheet.dismiss()
                    next.pick(start.way)
                    picked()
                }
            }
        }.show()
    }

    /**
     * When a message goes; [change] for one that has a time already. [from] is when the allowance a held turn waits for is
     * back: the hours start there, since it is refused before.
     */
    fun later(opening: Boolean, change: Boolean = false, from: Long? = null, draft: (() -> Unit)? = null, book: (Later) -> Unit) {
        PickSheet(activity, ui, words(if (change) R.string.chat_send_later_reschedule else R.string.chat_send_later_title)).fill { sheet ->
            // Not at any time yet, before the times.
            draft?.let {
                sheet.row(words(R.string.chat_drafts_keep), icon = R.drawable.ic_board_pencil) {
                    sheet.dismiss()
                    it()
                }
            }
            val now = System.currentTimeMillis()
            val pick: (Later) -> Unit = { later ->
                sheet.dismiss()
                book(later)
            }
            resets(sheet, spends(opening)?.let { Resets.of(it, spending(), now) }.orEmpty(), now, pick)
            for ((day, hours) in ComposerTime.offered(maxOf(now, from ?: now)).groupBy(::day)) {
                sheet.section(dayName(day, now))
                sheet.custom(grid(hours) { pick(Later(at = it)) })
            }
            sheet.row(words(R.string.chat_send_later_pick_time), icon = R.drawable.ic_clock) {
                sheet.dismiss()
                pickDay(book)
            }
            sheet.row(words(R.string.chat_send_later_after_agent), words(R.string.chat_send_later_after_agent_note), R.drawable.ic_land) {
                sheet.dismiss()
                afterAgent(book)
            }
        }.show()
    }

    // When the allowance the message spends is back (the web's `LaterTimes.vue`): a line for each, its times to either side
    // of the reset under what each side is. Its day stands by its name, where it is not today.
    private fun resets(sheet: PickSheet, resets: List<Reset>, now: Long, pick: (Later) -> Unit) {
        if (resets.isEmpty()) return
        val said = AllowanceWords(activity)
        val format = DateFormat.getTimeFormat(activity)
        val sided = resets.any { it.before != null }
        val rows = ui.column().apply { setPadding(ui.dp(20), 0, ui.dp(16), 0) }
        fun line(name: View, before: View?, after: View) = rows.addView(ui.row(name.apply { layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }).apply {
            for (side in if (sided) listOf(before ?: View(activity), after) else listOf(after)) {
                addView(side, LinearLayout.LayoutParams(ui.dp(SIDE), LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = ui.dp(6) })
            }
        })
        fun head(words: Int) = ui.text(words(words), Ui.Type.META, R.color.subtle).apply { gravity = Gravity.CENTER }
        line(ui.text(words(R.string.chat_send_later_reset), Ui.Type.LABEL, R.color.muted), head(R.string.chat_send_later_before), head(R.string.chat_send_later_after))
        for (reset in resets) {
            val name = reset.limit?.let(said::long) ?: words(R.string.chat_send_later_allowance)
            fun press(at: Long, side: Int, reopen: Boolean) = ui.button(format.format(at), Ui.Tier.BORING) { pick(Later(at = at, reopen = reopen)) }.apply {
                contentDescription = "$name, ${words(side)}, ${ages.clock(at, now)}"
            }
            val day = dayName(day(reset.after), now).takeIf { !DateUtils.isToday(reset.after) } ?: ages.elapsed((reset.after - now) / 60_000 * 60)
            line(
                ui.column(ui.text(name, Ui.Type.ITEM).apply { maxLines = 1; ellipsize = TextUtils.TruncateAt.END }, ui.text(day, Ui.Type.META, R.color.subtle)),
                reset.before?.let { press(it, R.string.chat_send_later_before, reopen = false) },
                press(reset.after, R.string.chat_send_later_after, reopen = reset.awaited),
            )
        }
        sheet.custom(rows)
    }

    private fun day(at: Long): Long = Calendar.getInstance().apply {
        timeInMillis = at
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }.timeInMillis

    private fun dayName(day: Long, now: Long): String = when {
        DateUtils.isToday(day) -> words(R.string.chat_send_later_today)
        day == day(day(now) + DateUtils.DAY_IN_MILLIS + DateUtils.DAY_IN_MILLIS / 2) -> words(R.string.chat_send_later_tomorrow)
        else -> DateUtils.formatDateTime(activity, day, DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_NO_YEAR)
    }

    // The whole hours, four to a line: a thumb's reach each, as the web's grid of hours.
    private fun grid(times: List<Long>, pick: (Long) -> Unit): View {
        val format = DateFormat.getTimeFormat(activity)
        val column = ui.column().apply { setPadding(ui.dp(16), ui.dp(4), ui.dp(16), ui.dp(4)) }
        times.chunked(PER_LINE).forEach { line ->
            val row = ui.row()
            (0 until PER_LINE).forEach { index ->
                val at = line.getOrNull(index)
                // Each hour a tool beside the others: the boring tier.
                val cell = if (at == null) View(activity) else ui.button(format.format(at), Ui.Tier.BORING) { pick(at) }.apply {
                    contentDescription = DateUtils.formatDateTime(activity, at, DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_WEEKDAY)
                }
                row.addView(cell, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                    marginStart = if (index == 0) 0 else ui.dp(6)
                })
            }
            column.addView(row)
        }
        return column
    }

    // Android's own date and time pickers, the day held within the thirty days the sandbox keeps a booking.
    private fun pickDay(book: (Later) -> Unit) {
        val now = System.currentTimeMillis()
        val day = Calendar.getInstance()
        DatePickerDialog(activity, { _, year, month, date ->
            val soon = Calendar.getInstance().apply { add(Calendar.HOUR_OF_DAY, 1) }
            TimePickerDialog(activity, { _, hour, minute ->
                val at = Calendar.getInstance().apply {
                    set(year, month, date, hour, minute, 0)
                    set(Calendar.MILLISECOND, 0)
                }.timeInMillis
                when (ComposerTime.check(at, System.currentTimeMillis())) {
                    ComposerTime.Check.PASSED -> Toast.makeText(activity, words(R.string.chat_send_later_passed), Toast.LENGTH_LONG).show()
                    ComposerTime.Check.OUT_OF_RANGE -> Toast.makeText(activity, words(R.string.chat_send_later_out_of_range), Toast.LENGTH_LONG).show()
                    ComposerTime.Check.OK -> book(Later(at = at))
                }
            }, soon.get(Calendar.HOUR_OF_DAY), 0, DateFormat.is24HourFormat(activity)).showOverSandbox(activity)
        }, day.get(Calendar.YEAR), day.get(Calendar.MONTH), day.get(Calendar.DAY_OF_MONTH)).apply {
            datePicker.minDate = now
            datePicker.maxDate = now + ComposerTime.LONGEST
        }.showOverSandbox(activity)
    }

    // Each with how its work gets in, which is what the message waits for: by itself, or once somebody lands it.
    private fun afterAgent(book: (Later) -> Unit) {
        var targets: List<WaitTarget>? = null
        var byDefault = landing?.byDefault
        val menu = PickSheet(activity, ui, words(R.string.chat_send_later_after_agent)).searchable(words(R.string.chat_send_later_filter)).fill { sheet ->
            val shown = targets?.filter { sheet.query.isEmpty() || cardTitle(it.agent).lowercase().contains(sheet.query) } ?: return@fill
            if (shown.isEmpty()) sheet.note(words(R.string.chat_send_later_no_agents))
            shown.forEach { target ->
                val lands = when (target.lands) {
                    WaitLands.Itself -> true
                    WaitLands.You -> false
                    WaitLands.AsSet -> byDefault
                    WaitLands.Workspace -> null
                }
                val said = when {
                    target.lands == WaitLands.Workspace -> R.string.chat_send_later_in_workspace
                    lands == null -> null
                    else -> if (lands) R.string.chat_send_later_lands_by_itself else R.string.chat_send_later_waits_for_you
                }
                sheet.row(cardTitle(target.agent), said?.let { words(it) }, R.drawable.ic_land) {
                    sheet.dismiss()
                    book(Later(after = target.agent))
                }
            }
        }
        menu.show()
        Calls.send(Request.WaitTargets(RequestWaitTargetsInner(agent))) { outcome ->
            targets = (outcome as? Outcome.WaitTargets)?.content?.targets.orEmpty()
            menu.refill()
            if (byDefault != null || targets.orEmpty().none { it.lands == WaitLands.AsSet }) return@send
            Calls.send(Request.SessionDefaults) { said ->
                byDefault = (said as? Outcome.SessionDefaults)?.content?.landsByDefault ?: return@send
                menu.refill()
            }
        }
    }

    // ---- Shared.

    /** This sandbox's agents but this one and the subagents, newest first: the copies a new one can start from. */
    private fun cards(): List<BoardCard> =
        AppState.snapshot.board.orEmpty().filter { it.id != agent && it.parent == null }.sortedByDescending { it.updatedAt }

    fun cardTitle(id: String): String =
        AppState.snapshot.board?.firstOrNull { it.id == id }?.title ?: words(vocabulary.untitledAgent)

    /** The open sandbox's words for what the composer picks and names. */
    private val vocabulary: Vocabulary get() = AppState.snapshot.words

    private fun words(id: Int, vararg args: Any): String = activity.getString(id, *args)

    private companion object {
        const val ROOT = "root"
        const val PER_LINE = 4
        /** The width of a time beside a reset's name. */
        const val SIDE = 84
        /** A sandbox's logo in the list of where a new agent runs. */
        const val SANDBOX_LOGO = 28
    }
}

/** Send later's arithmetic, pure so it is tested without a screen: the hours offered, a booking's bounds. */
object ComposerTime {
    /** The sandbox keeps a booking up to thirty days. */
    const val LONGEST = 30L * 24 * 60 * 60 * 1000
    private const val SHORTEST = 60L * 1000
    /** The hours ahead offered one by one, and the morning ones offered besides: an evening's message is mostly for those. */
    private const val AHEAD = 8
    private val MORNING = 7..10

    enum class Check { OK, PASSED, OUT_OF_RANGE }

    /** The next [count] whole hours after [now], each at least a minute ahead. */
    fun nextHours(now: Long, count: Int): List<Long> {
        val hour = Calendar.getInstance().apply {
            timeInMillis = now
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            add(Calendar.HOUR_OF_DAY, 1)
            if (timeInMillis - now < SHORTEST) add(Calendar.HOUR_OF_DAY, 1)
        }
        return List(count) {
            hour.timeInMillis.also { hour.add(Calendar.HOUR_OF_DAY, 1) }
        }
    }

    /** The hours a press books at: the next few, whichever day they fall on, then tomorrow's morning. */
    fun offered(now: Long): List<Long> {
        val morning = MORNING.map { hour ->
            Calendar.getInstance().apply {
                timeInMillis = now
                add(Calendar.DAY_OF_MONTH, 1)
                set(Calendar.HOUR_OF_DAY, hour)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }.timeInMillis
        }
        return (nextHours(now, AHEAD) + morning).distinct().sorted()
    }

    /** Whether the sandbox would take a booking for [at]: from a minute to thirty days ahead. */
    fun check(at: Long, now: Long): Check =
        when {
            at <= now -> Check.PASSED
            at - now < SHORTEST || at - now > LONGEST -> Check.OUT_OF_RANGE
            else -> Check.OK
        }
}
