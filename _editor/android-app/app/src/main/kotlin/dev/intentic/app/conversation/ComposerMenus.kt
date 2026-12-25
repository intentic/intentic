package dev.intentic.app.conversation

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.icu.text.RelativeDateTimeFormatter
import android.icu.text.RelativeDateTimeFormatter.Direction
import android.icu.text.RelativeDateTimeFormatter.RelativeUnit
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.view.View
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import dev.intentic.app.R
import dev.intentic.app.core.AccountChoice
import dev.intentic.app.core.AgentMode
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BranchChoice
import dev.intentic.app.core.Calls
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RoleChoice
import dev.intentic.app.core.RunnerChoice
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.StartBranch
import dev.intentic.app.shell.sandboxLogo
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.app.web.WebActivity
import java.text.NumberFormat
import java.util.Calendar

/**
 * The sheets the composer opens, one per choice, each the phone form of a web menu: the model picker
 * (`ChatModelPicker.vue`), effort (`ComposerEffort.vue`), More (`ComposerMoreMenu.vue`) and what it holds, who reads a
 * new conversation (`SealChoice.vue`), and Send later (`ComposerSendLater.vue`). Each writes into [picks] and
 * calls [changed], which redraws the composer's row.
 */
class ComposerMenus(private val activity: ComponentActivity, private val ui: Ui, private val picks: Picks, private val changed: () -> Unit) {
    /** The agent the screen shows, null for a new one: no agent is a start or a wait for itself. */
    var agent: String? = null

    /** The model the conversation runs on now, from its card: what the picker ticks before anything is picked. */
    var running: String? = null

    /** The effort its last turn ran at, from its card: what the rungs light before an effort is picked. */
    var runningEffort: String? = null

    /** A turn is under way: it finishes on what it started with, and a pick is for the message after it. */
    var live = false

    private var modelsRead = false
    private var modelsFailed: String? = null
    private val runnerLabels = HashMap<String, String>()
    private var runnersRead: List<RunnerChoice>? = null
    private var runnersOf: String? = null
    private val roleLabels = HashMap<String, String>()

    /** Reads the model list; the composer asks once it opens, so the pill names the model before the picker is opened. */
    fun loadModels(then: () -> Unit = {}) {
        Calls.send(Request.Models) { outcome ->
            when (outcome) {
                is Outcome.Models -> {
                    Catalog.providers = outcome.content.providers
                    modelsRead = true
                    modelsFailed = null
                }
                is Outcome.Failed -> modelsFailed = outcome.content.message
                else -> Unit
            }
            then()
        }
    }

    /** The provider and model the next message goes on: those picked, else what the conversation runs, else the default. */
    fun current(): Pair<String, String?> {
        val model = picks.model ?: running
        val provider = picks.provider ?: Catalog.providerOf(model)?.id ?: Catalog.starting()
        return provider to (model ?: Catalog.provider(provider)?.defaultModel)
    }

    /**
     * The effort tiers the next message's model takes, weakest first (`effortsFor`): its own row's, else its sign-in's
     * ladder; none for an installed agent or an endpoint no vendor owns, nor before the list has been read.
     */
    fun efforts(): List<String> {
        val (provider, model) = current()
        return Catalog.model(provider, model)?.efforts?.takeIf { it.isNotEmpty() } ?: Catalog.provider(provider)?.ladder.orEmpty()
    }

    /** The tier the next message runs at, one of [efforts] ([Picks.effortInForce]); [opening] before its first message. */
    fun effortInForce(opening: Boolean): String? = picks.effortInForce(efforts(), runningEffort, opening)

    // ---- Model and effort.

    fun model(opening: Boolean) {
        val menu = PickSheet(activity, ui, words(R.string.shared_model)).searchable(words(R.string.chat_model_picker_search_models))
        menu.fill { sheet -> drawModels(sheet, opening) }
        menu.show()
        loadModels {
            menu.refill()
            changed()
        }
    }

    private fun drawModels(sheet: PickSheet, opening: Boolean) {
        val query = sheet.query
        val auto = words(R.string.chat_words_auto_label)
        val onAuto = opening && picks.auto
        keeps(sheet)
        if (Catalog.unconnected) return connectFirst(sheet)
        // Auto reads a first message, so a conversation under way has no such choice.
        if (opening && (query.isEmpty() || auto.lowercase().contains(query))) {
            sheet.row(auto, words(R.string.chat_chat_model_picker_auto_description), R.drawable.ic_sparkles, checked = onAuto) {
                picks.auto = true
                picks.account = null
                picks.effort = null
                changed()
                sheet.dismiss()
            }
        }
        val providers = Catalog.providers
        sheet.searching(providers.filter { it.runnable }.sumOf { it.models.size.coerceAtLeast(1) } > SEARCHED)
        if (providers.isEmpty()) {
            when {
                modelsFailed != null -> sheet.note(words(R.string.chat_model_picker_couldnt_load_models), danger = true)
                modelsRead -> connectFirst(sheet)
                else -> sheet.note(words(R.string.chat_model_picker_loading_models))
            }
            return
        }
        val runnable = providers.filter { it.runnable }
        val (provider, model) = current()
        var listed = false
        runnable.forEach { offer ->
            // A provider with no catalog (an ACP agent) is one choice of its own: its own default model.
            val choices: List<ModelChoice?> = offer.models.ifEmpty { listOf(null) }
            val shown = choices.filter { choice ->
                query.isEmpty() || offer.label.lowercase().contains(query) ||
                    choice?.label?.lowercase()?.contains(query) == true || choice?.id?.lowercase()?.contains(query) == true
            }
            if (shown.isEmpty()) return@forEach
            listed = true
            sheet.section(offer.label)
            shown.forEach { choice ->
                // Nearly every model reasons, so only the odd one out is said.
                val fast = words(R.string.chat_catalog_fast).takeIf { choice?.fast == true }
                val ticked = !onAuto && provider == offer.id && (choice == null || model == choice.id)
                sheet.row(choice?.label ?: offer.label, choice?.description, value = fast, checked = ticked) {
                    pickModel(offer, choice)
                    sheet.dismiss()
                }
            }
        }
        if (!listed) sheet.note(words(R.string.chat_model_picker_no_models_match))
        // The accounts that pay for the model, once there is a choice between them; Auto picks one itself.
        if (!onAuto && query.isEmpty()) {
            Catalog.provider(provider)?.accounts?.takeIf { it.size > 1 }?.let { drawAccounts(sheet, it) }
        }
    }

    // Nothing in the sandbox can run: the way to connect a model is the list (`PickerConnectFirst.vue`).
    private fun connectFirst(sheet: PickSheet) {
        sheet.row(words(R.string.chat_model_picker_nothing_connected), icon = R.drawable.glyph_key) {
            sheet.dismiss()
            connect()
        }
    }

    /** The sandbox's own page where a model is connected, the web's; the list is read again when the app is back from it. */
    fun connect() = WebActivity.open(activity, WebActivity.onSandbox("/sandbox/models", AppState.snapshot.open), words(R.string.shared_models))

    // Said over the choices while a turn runs: what is picked reaches the next message, not the one being worked on.
    private fun keeps(sheet: PickSheet) {
        if (!live || sheet.query.isNotEmpty()) return
        val label = Catalog.model(null, running)?.label
        sheet.note(if (label == null) words(R.string.chat_chat_model_picker_turn_keeps_its_model) else words(R.string.chat_chat_model_picker_turn_keeps_model, label))
    }

    private fun pickModel(offer: ModelProvider, choice: ModelChoice?) {
        picks.auto = false
        if (picks.provider != offer.id) picks.account = null
        picks.provider = offer.id
        picks.model = choice?.id
        if (picks.effort != null && picks.effort !in efforts()) picks.effort = null
        changed()
    }

    private fun drawAccounts(sheet: PickSheet, accounts: List<AccountChoice>) {
        sheet.section(words(R.string.chat_chat_capacity_rail_accounts))
        sheet.row(words(R.string.chat_picker_accounts_any_account), words(R.string.chat_picker_accounts_most_room), checked = picks.account == null) {
            picks.account = null
            changed()
            sheet.dismiss()
        }
        accounts.forEach { account ->
            // One that reads used up or signed out stays pickable, as on the web: the reading lags, the provider decides.
            sheet.row(account.label, accountNote(account), checked = picks.account == account.id) {
                picks.account = account.id
                changed()
                sheet.dismiss()
            }
        }
    }

    private fun accountNote(account: AccountChoice): String? {
        val used = account.used
        return when {
            account.needsSignIn -> words(R.string.agents_agent_status_signed_out)
            used != null && used >= 1.0 ->
                account.resetsAt?.let { words(R.string.chat_picker_accounts_allowance_used_up_reopens, relative(it.toLong())) }
                    ?: words(R.string.chat_picker_accounts_allowance_used_up)
            used != null -> words(R.string.chat_usage_status_percent_left, NumberFormat.getPercentInstance().format(1.0 - used))
            else -> account.email?.takeIf { it != account.label }
        }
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
                    picks.effort = level
                    changed()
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

    /**
     * The settings at their defaults but those the composer shows [elsewhere], and with something to send, when it goes
     * ([later], as holding Send).
     */
    fun more(opening: Boolean, later: ((Later) -> Unit)?, elsewhere: Set<Control> = emptySet()) {
        PickSheet(activity, ui, words(R.string.chat_chat_pane_message)).fill { sheet ->
            later?.let { book ->
                sheet.row(words(R.string.chat_send_later_title), words(R.string.chat_send_later_caret_note), R.drawable.ic_clock) {
                    sheet.dismiss()
                    this.later(book)
                }
            }
            (picks.overflow(opening) - elsewhere).forEach { control ->
                sheet.row(title(control), note(control), icon(control), value = value(control)) {
                    sheet.dismiss()
                    open(control)
                }
            }
        }.show()
    }

    fun open(control: Control) =
        when (control) {
            Control.MODE -> mode()
            Control.PLACEMENT -> placement()
            Control.START -> start()
            Control.ROLE -> role()
            Control.LAND -> land()
        }

    fun title(control: Control): String =
        words(
            when (control) {
                Control.MODE -> R.string.chat_words_agent_mode
                Control.PLACEMENT -> R.string.chat_words_where_runs
                Control.START -> R.string.chat_composer_more_start_from
                Control.ROLE -> R.string.chat_words_acts
                Control.LAND -> R.string.chat_composer_more_land_when_done
            },
        )

    private fun note(control: Control): String =
        words(
            when (control) {
                Control.MODE -> R.string.chat_composer_more_how_much_may_do
                Control.PLACEMENT -> R.string.chat_composer_more_where_runs_note
                Control.START -> R.string.chat_composer_more_start_from_note
                Control.ROLE -> R.string.chat_composer_more_one_roles_accounts_only
                Control.LAND -> R.string.chat_composer_more_land_when_done_note
            },
        )

    fun icon(control: Control): Int =
        when (control) {
            Control.MODE -> R.drawable.ic_mode
            Control.PLACEMENT -> R.drawable.ic_desktop
            Control.START -> R.drawable.ic_branch
            Control.ROLE -> R.drawable.ic_users
            Control.LAND -> R.drawable.ic_land
        }

    /** What [control] is set to, as its chip and its More row say it. */
    fun value(control: Control): String =
        when (control) {
            Control.MODE -> modeLabel(picks.mode)
            Control.PLACEMENT -> picks.runner?.let { runnerLabels[it] ?: it } ?: words(R.string.chat_composer_quick_pick_here)
            Control.START -> picks.fromBranch?.branch ?: picks.fromCopy?.let(::cardTitle) ?: words(R.string.workspace_workspace_scope_chip_main_line)
            Control.ROLE -> when (val role = picks.actsAs) {
                null -> words(R.string.sandbox_built_in_roles_full_access)
                Picks.NO_ACCOUNTS -> words(R.string.sandbox_built_in_roles_no_accounts)
                else -> roleLabels[role] ?: role
            }
            Control.LAND -> words(if (picks.lands == true) R.string.chat_chat_pane_lands_when_done else R.string.chat_chat_pane_holds_on_branch)
        }

    fun modeLabel(mode: AgentMode): String =
        words(
            when (mode) {
                AgentMode.Default -> R.string.chat_catalog_manual
                AgentMode.Plan -> R.string.chat_catalog_plan
                AgentMode.BypassPermissions -> R.string.chat_catalog_auto
            },
        )

    fun mode() {
        PickSheet(activity, ui, words(R.string.chat_words_agent_mode)).fill { sheet ->
            MODES.forEach { (mode, note) ->
                sheet.row(modeLabel(mode), words(note), checked = picks.mode == mode) {
                    picks.mode = mode
                    changed()
                    sheet.dismiss()
                }
            }
        }.show()
    }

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
                picks.runner = null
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
                        picks.runner = runner.id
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
            if (copies.isNotEmpty()) sheet.section(words(R.string.shared_agents))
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
        PickSheet(activity, ui, words(R.string.chat_composer_more_land_when_done)).fill { sheet ->
            sheet.row(words(R.string.chat_composer_more_on), words(R.string.chat_composer_more_land_when_done_note), checked = picks.lands == true) {
                picks.lands = true
                changed()
                sheet.dismiss()
            }
            sheet.row(words(R.string.chat_composer_more_off), words(R.string.chat_composer_more_hold_on_branch_note), checked = picks.lands != true) {
                picks.lands = null
                changed()
                sheet.dismiss()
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

    /** When a booked message goes: at [at] (epoch milliseconds), or once agent [after]'s work lands. */
    data class Later(val at: Long? = null, val after: String? = null)

    fun later(book: (Later) -> Unit) {
        PickSheet(activity, ui, words(R.string.chat_send_later_title)).fill { sheet ->
            val now = System.currentTimeMillis()
            val (today, tomorrow) = ComposerTime.offered(now).partition { DateUtils.isToday(it) }
            val pick: (Long) -> Unit = { at ->
                sheet.dismiss()
                book(Later(at = at))
            }
            sheet.section(words(R.string.chat_send_later_send_at))
            if (today.isNotEmpty()) sheet.custom(grid(today, pick))
            if (tomorrow.isNotEmpty()) {
                sheet.section(words(R.string.chat_send_later_tomorrow))
                sheet.custom(grid(tomorrow, pick))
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

    // The next whole hours, four to a line: a thumb's reach each, as the web's grid of hours.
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
            }, soon.get(Calendar.HOUR_OF_DAY), 0, DateFormat.is24HourFormat(activity)).show()
        }, day.get(Calendar.YEAR), day.get(Calendar.MONTH), day.get(Calendar.DAY_OF_MONTH)).apply {
            datePicker.minDate = now
            datePicker.maxDate = now + ComposerTime.LONGEST
        }.show()
    }

    private fun afterAgent(book: (Later) -> Unit) {
        PickSheet(activity, ui, words(R.string.chat_send_later_after_agent)).searchable(words(R.string.chat_send_later_filter)).fill { sheet ->
            val targets = ComposerTime.waitTargets(AppState.snapshot.board.orEmpty(), agent)
                .filter { sheet.query.isEmpty() || cardTitle(it.id).lowercase().contains(sheet.query) }
            if (targets.isEmpty()) sheet.note(words(R.string.chat_send_later_no_agents))
            targets.forEach { card ->
                sheet.row(cardTitle(card.id), card.activity ?: card.model, R.drawable.ic_land) {
                    sheet.dismiss()
                    book(Later(after = card.id))
                }
            }
        }.show()
    }

    // ---- Shared.

    /** This sandbox's agents but this one and the subagents, newest first: the copies a new one can start from. */
    private fun cards(): List<BoardCard> =
        AppState.snapshot.board.orEmpty().filter { it.id != agent && it.parent == null }.sortedByDescending { it.updatedAt }

    fun cardTitle(id: String): String =
        AppState.snapshot.board?.firstOrNull { it.id == id }?.title ?: words(R.string.agents_agent_status_untitled_agent)

    // "in 3 hours", as it reads inside a sentence: DateUtils' own opens one, with a capital.
    private fun relative(at: Long): String {
        val minutes = ((at - System.currentTimeMillis()) / 60_000.0).coerceAtLeast(1.0)
        val (count, unit) = when {
            minutes < 60 -> minutes to RelativeUnit.MINUTES
            minutes < 48 * 60 -> minutes / 60 to RelativeUnit.HOURS
            else -> minutes / (24 * 60) to RelativeUnit.DAYS
        }
        return RelativeDateTimeFormatter.getInstance(activity.resources.configuration.locales[0]).format(Math.round(count).toDouble(), Direction.NEXT, unit)
    }

    private fun words(id: Int, vararg args: Any): String = activity.getString(id, *args)

    private companion object {
        const val ROOT = "root"
        val MODES = listOf(
            AgentMode.Default to R.string.chat_catalog_ask_before_each_edit,
            AgentMode.Plan to R.string.chat_catalog_propose_plan_wait_approval,
            AgentMode.BypassPermissions to R.string.chat_catalog_run_everything_without_asking,
        )
        const val PER_LINE = 4
        /** A sandbox's logo in the list of where a new agent runs. */
        const val SANDBOX_LOGO = 28
        /** The most models a list is read through; past it, it is searched. */
        const val SEARCHED = 8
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

    /**
     * The agents a message can wait for (`waitTargets.ts`): not this one, not a subagent (its work lands into its
     * parent), and with something still to land: a turn under way, or one stopped, waiting, refused or ready. Work
     * under way first, then work waiting on a press, each newest first.
     */
    fun waitTargets(cards: List<BoardCard>, self: String?): List<BoardCard> =
        cards.filter { it.id != self && it.parent == null && (it.working || it.status in PENDING) }
            .sortedWith(compareBy<BoardCard> { rank(it) }.thenByDescending { it.updatedAt })

    private val PENDING = setOf("awaiting", "ready", "conflict", "error", "interrupted", "stopped")

    private fun rank(card: BoardCard): Int =
        when {
            card.working || card.status == "awaiting" -> 0
            card.status == "ready" || card.status == "conflict" -> 1
            else -> 2
        }
}
