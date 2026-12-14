package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import dev.intentic.app.R
import dev.intentic.app.core.AgentMode
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CommandChoice
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.OutcomeSealInner
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestCommandsInner
import dev.intentic.app.core.RequestDraftInner
import dev.intentic.app.core.RequestFindFilesInner
import dev.intentic.app.core.RequestKeepDraftInner
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.ui.Ui

/**
 * What the person writes into the conversation, the phone form of the web's composer (`ChatPane.vue`'s box): staged
 * files over a field that grows to six lines, and under it a row with Attach, the model, its effort, the choices set
 * for this message as chips, who reads a new conversation, More, and dictation until there are words, then Send and
 * Send later. Typing `/` lists the commands and `@` the settings and the workspace's files. Steer while a run is live
 * (the agent reads it between its tool calls), with Stop turn over the box. The draft is kept per conversation by the
 * core, so it outlives the screen.
 */
@SuppressLint("ViewConstructor")
class Composer(
    private val activity: ComponentActivity,
    private val ui: Ui,
    private val send: (Composed) -> Unit,
    private val stop: () -> Unit,
) : LinearLayout(activity) {
    private val picks = Picks()
    private val menus = ComposerMenus(activity, ui, picks, ::redraw)
    private val attachments = Attachments(activity, ui, ::refreshSend)
    private val main = Handler(Looper.getMainLooper())

    private var agent: String? = null
    private var fresh: Boolean? = null
    private var turn: Boolean? = null
    private var waiting = false
    private var override: CharSequence? = null
    private var seal: OutcomeSealInner? = null
    private var commands: List<CommandChoice> = emptyList()
    private var commandsOf: String? = null
    private var found: Pair<String, List<String>>? = null
    private var kept = ""
    private var watching: AutoCloseable? = null

    /** The conversation has not had its first message: that message carries where it runs, starts and lands. */
    private val opening: Boolean get() = fresh ?: (agent == null)

    private val notice = ui.text("", 13f, 400, R.color.danger).apply {
        visibility = View.GONE
        setPadding(ui.dp(4), 0, ui.dp(4), ui.dp(6))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val queued = ui.text(words(R.string.chat_chat_message_view_waiting_to_send), 13f, 400, R.color.muted).apply {
        visibility = View.GONE
        setPadding(ui.dp(4), 0, ui.dp(4), ui.dp(6))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val popover = ComposerPopover(ui)
    private val halt: TextView = ui.button(words(R.string.chat_composer_intent_stop_turn), Ui.Tone.SECONDARY) { stop() }.apply {
        visibility = View.GONE
    }
    private val input = Field(activity).apply {
        inputType = FIELD
        // Enter is a new line on a phone; only Send sends.
        imeOptions = EditorInfo.IME_FLAG_NO_ENTER_ACTION
        maxLines = 6
        minimumHeight = ui.dp(48)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setTextColor(ui.color(R.color.content))
        setHintTextColor(ui.color(R.color.subtle))
        typeface = ui.face(R.font.public_sans, 400)
        background = null
        setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(4))
    }
    private val pills = ui.row()
    private val attach = ui.iconButton(R.drawable.ic_attach, words(R.string.chat_chat_pane_attach_files)) { attachments.open() }
    private val more = ui.iconButton(R.drawable.ic_tune, words(R.string.chat_chat_pane_more_composer_settings)) { menus.more(opening) }
    private val mic = ui.iconButton(R.drawable.ic_mic, words(R.string.chat_composer_voice_dictate)) { dictate() }
    private val go = ui.iconButton(R.drawable.ic_send, words(R.string.ui_action_send)) { submit() }.apply {
        setImageDrawable(ui.icon(R.drawable.ic_send, R.color.fill_content))
        val disc = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(ui.color(R.color.primary_fill))
        }
        background = RippleDrawable(ColorStateList.valueOf(ui.color(R.color.primary_tint)), InsetDrawable(disc, ui.dp(6)), null)
    }
    private val later = ui.iconButton(R.drawable.ic_expand, words(R.string.chat_send_later_title)) { menus.later(::book) }

    private val dictation = activity.activityResultRegistry.register("composer-dictate", activity, ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@register
        val heard = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        if (heard.isNullOrBlank()) say(words(R.string.chat_composer_voice_failed)) else insert(heard)
    }

    private val keep = Runnable { keepDraft() }
    private var searching: Runnable? = null

    init {
        orientation = VERTICAL
        setPadding(ui.dp(12), ui.dp(8), ui.dp(12), ui.dp(8))
        setBackgroundColor(ui.color(R.color.canvas))
        addView(notice)
        addView(queued)
        addView(ui.spaced(popover, bottom = 8))
        addView(ui.spaced(halt, bottom = 8))
        val scroller = HorizontalScrollView(activity).apply {
            isHorizontalScrollBarEnabled = false
            addView(pills)
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        val toolbar = ui.row(attach, scroller, more, mic, go, later).apply { setPadding(ui.dp(2), 0, ui.dp(2), ui.dp(2)) }
        addView(ui.column(attachments.strip, input, toolbar).apply {
            background = ui.surface(R.color.card, radius = 16, stroke = R.color.line_strong)
        })
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                refreshSend()
                refreshLists()
                main.removeCallbacks(keep)
                main.postDelayed(keep, DRAFT_DELAY)
            }
        })
        input.moved = ::refreshLists
        redraw()
        refreshSend()
        menus.loadModels(::redraw)
        Calls.send(Request.Seal) { outcome ->
            if (outcome is Outcome.Seal) {
                seal = outcome.content
                redraw()
            }
        }
        // After the screen has said which conversation this is ([agent]), whose kept draft this then reads.
        main.post(::readDraft)
    }

    var draft: String
        get() = input.text.toString()
        set(value) {
            input.setText(value)
            input.setSelection(input.length())
        }

    /** Which conversation the box writes to, null for a new one: its kept draft fills an empty box. */
    fun agent(id: String?) {
        agent = id
        fresh = null
        menus.agent = id
        menus.running = AppState.snapshot.board?.firstOrNull { it.id == id }?.model
        commandsOf = null
        redraw()
        readDraft()
    }

    /** Whether the conversation has had its first message, for a screen that opens one before anything was said. */
    fun opened(started: Boolean) {
        fresh = !started
        redraw()
    }

    /** What the empty box says instead of its own hint while a card waits ("Pick above…"); null gives the box's back. */
    fun hint(words: CharSequence?) {
        override = words
        refreshHint()
    }

    // Told on every Rows event, so it changes the views only when the state does: setting a label lays the whole screen
    // out again, sixty times a second while a turn streams.
    fun live(running: Boolean) {
        if (turn == running) return
        turn = running
        halt.visibility = if (running) View.VISIBLE else View.GONE
        refreshSend()
        refreshHint()
    }

    fun busy(waiting: Boolean) {
        this.waiting = waiting
        refreshSend()
    }

    /** The message went, or waits in the core's outbox ([queued]) until the sandbox is reachable again. */
    fun sent(queued: Boolean = false) {
        input.text.clear()
        main.removeCallbacks(keep)
        keepDraft()
        attachments.clear()
        popover.hide()
        say(null)
        this.queued.visibility = if (queued) View.VISIBLE else View.GONE
        if (fresh == true) fresh = false
        redraw()
    }

    fun say(message: String?) = note(message, R.color.danger)

    // A command answered here, said under the words rather than sent.
    private fun tell(message: String) = note(message, R.color.muted)

    private fun note(message: String?, ink: Int) {
        notice.setTextColor(ui.color(ink))
        notice.visibility = if (message == null) View.GONE else View.VISIBLE
        notice.text = message
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        watching = AppState.watch(::seen)
    }

    override fun onDetachedFromWindow() {
        watching?.close()
        watching = null
        main.removeCallbacks(keep)
        keepDraft()
        super.onDetachedFromWindow()
    }

    private fun seen(snapshot: Snapshot) {
        // The outbox goes once the sandbox answers again.
        if (snapshot.link is LinkState.Live && queued.visibility == View.VISIBLE) queued.visibility = View.GONE
        val model = snapshot.board?.firstOrNull { it.id == agent }?.model
        if (agent != null && model != menus.running) {
            menus.running = model
            redraw()
        }
    }

    // ---- The row under the words.

    private fun redraw() {
        pills.removeAllViews()
        val (provider, model) = menus.current()
        val auto = opening && picks.auto
        val providerName = Catalog.provider(provider)?.label ?: provider
        val label = if (auto) words(R.string.chat_words_auto_label) else Catalog.label(provider, model) ?: providerName
        pills.addView(pill(label, if (auto) R.drawable.ic_sparkles else null, words(R.string.chat_chat_pane_provider_model, providerName, label), expands = true) {
            menus.model(opening)
        })
        if (!auto) {
            val level = picks.effort?.let(menus::effortLabel)
            pills.addView(pill(level ?: words(R.string.chat_composer_quick_pick_effort), R.drawable.ic_bolt, words(R.string.chat_effort_meter_reasoning_effort2, level ?: menus.defaultEffort())) {
                menus.effort()
            })
        }
        picks.chips(opening).forEach { control ->
            val value = menus.value(control)
            pills.addView(pill(value, menus.icon(control), "${menus.title(control)}: $value") { menus.open(control, opening) })
        }
        seal?.takeIf { opening && it.offered }?.let { house ->
            val private = picks.private ?: house.startsPrivate
            val said = words(if (private) R.string.chat_seal_private else R.string.chat_seal_shared)
            pills.addView(pill(said, if (private) R.drawable.ic_lock else R.drawable.ic_unlock, "${words(R.string.chat_seal_who)}: $said") {
                menus.seal(house.startsPrivate)
            })
        }
        refreshHint()
    }

    // A pill drawn 32dp tall inside a 48dp target, so a row of them stays a row a thumb can hit.
    private fun pill(label: String, icon: Int?, description: String, expands: Boolean = false, onClick: () -> Unit): TextView =
        ui.text(label, 13f, 500, R.color.content).apply {
            maxLines = 1
            maxWidth = ui.dp(180)
            ellipsize = android.text.TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            minHeight = ui.dp(48)
            setPadding(ui.dp(10), 0, ui.dp(if (expands) 6 else 10), 0)
            compoundDrawablePadding = ui.dp(4)
            val size = ui.dp(16)
            val lead = icon?.let { ui.icon(it, R.color.muted).apply { setBounds(0, 0, size, size) } }
            val tail = if (expands) ui.icon(R.drawable.ic_expand, R.color.muted).apply { setBounds(0, 0, size, size) } else null
            setCompoundDrawablesRelative(lead, null, tail, null)
            val ground = ui.surface(R.color.canvas, radius = 16, stroke = R.color.line)
            background = InsetDrawable(RippleDrawable(ColorStateList.valueOf(ui.color(R.color.primary_tint)), ground, null), 0, ui.dp(8), 0, ui.dp(8))
            contentDescription = description
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(6) }
        }

    // Dictation until there is something to send, then Send and Send later; Steer turn while a run is live.
    private fun refreshSend() {
        val staged = input.text.isNotBlank() || attachments.any
        go.visibility = if (staged) View.VISIBLE else View.GONE
        later.visibility = go.visibility
        mic.visibility = if (staged) View.GONE else View.VISIBLE
        go.isEnabled = !waiting
        go.alpha = if (waiting) 0.6f else 1f
        go.contentDescription = words(if (turn == true) R.string.chat_composer_intent_hint_steer else R.string.ui_action_send)
    }

    // The box's hint names what a message does now (`composerIntent.ts` placeholderFor): steer the running turn, or
    // ask the model it goes to; with nothing connected, the task without a vendor.
    private fun refreshHint() {
        val provider = Catalog.provider(menus.current().first)?.label
        input.hint = override ?: when {
            Catalog.providers.isNotEmpty() && Catalog.providers.none { it.runnable } -> words(R.string.chat_composer_intent_unconnected_placeholder)
            opening && picks.auto || provider == null -> words(R.string.chat_words_ask_anything)
            turn == true -> words(R.string.chat_composer_intent_placeholder_steer, provider)
            else -> words(R.string.chat_composer_intent_placeholder_idle, provider)
        }
    }

    // ---- Sending.

    private fun submit() {
        val text = ready() ?: return
        ComposerText.slash(text)?.let { slash ->
            LocalCommand.of(slash.name, commands.map { it.name })?.let { return answer(it, slash) }
        }
        send(compose(text))
    }

    // A booking goes now, with when it is to send: the sandbox holds it until then.
    private fun book(later: ComposerMenus.Later) {
        val text = ready() ?: return
        send(compose(text, later.at, later.after))
    }

    // The words to send, once every staged file is in the workspace; null when there is nothing to send yet.
    private fun ready(): String? {
        if (waiting) return null
        val text = input.text.toString().trim()
        if (text.isEmpty() && !attachments.any) return null
        if (attachments.uploading) return null.also { say(words(R.string.chat_composer_intent_refusal_uploading)) }
        if (attachments.failed) return null.also { say(words(R.string.chat_composer_intent_refusal_upload_failed)) }
        return text
    }

    private fun compose(text: String, at: Long? = null, after: String? = null): Composed {
        val options = picks.options(ComposerText.mentions(text), opening)
        return Composed(text, attachments.paths, options.copy(sendAt = at?.toDouble(), sendAfter = after))
    }

    // The `/` commands this app answers itself (`slashCommands.ts`); the rest are the agent's, sent as words.
    private fun answer(command: LocalCommand, slash: ComposerText.Slash) {
        if (!command.native) return say(words(R.string.chat_slash_commands_unavailable, slash.name))
        val args = slash.args
        when (command) {
            LocalCommand.HELP -> {
                input.text.clear()
                showCommands("", help = true)
            }
            LocalCommand.MODEL -> if (args.isEmpty()) {
                input.text.clear()
                menus.model(opening)
            } else {
                setModel(args)
            }
            LocalCommand.EFFORT -> if (args.isEmpty()) {
                input.text.clear()
                menus.effort()
            } else {
                setEffort(args)
            }
            LocalCommand.PLAN -> {
                picks.mode = AgentMode.Plan
                redraw()
                if (args.isEmpty()) {
                    input.text.clear()
                    tell(words(R.string.chat_slash_commands_plan_on))
                } else {
                    send(compose(args))
                }
            }
            LocalCommand.STATUS -> {
                input.text.clear()
                tell(status())
            }
            LocalCommand.CLEAR -> {
                input.text.clear()
                activity.startActivity(ConversationActivity.intent(activity, null))
            }
            LocalCommand.STOP -> {
                input.text.clear()
                if (turn == true) stop() else tell(words(R.string.chat_slash_commands_nothing_running))
            }
            else -> say(words(R.string.chat_slash_commands_unavailable, slash.name))
        }
    }

    private fun setModel(query: String) {
        val needle = query.lowercase()
        val offers = Catalog.providers.filter { it.runnable }.flatMap { offer -> offer.models.map { offer to it } }
        val hit = offers.firstOrNull { (_, model) -> model.id.lowercase() == needle || model.label.lowercase() == needle }
            ?: offers.firstOrNull { (_, model) -> model.id.lowercase().contains(needle) || model.label.lowercase().contains(needle) }
        if (hit == null) return say(words(R.string.chat_slash_commands_no_model_match, query))
        picks.auto = false
        if (picks.provider != hit.first.id) picks.account = null
        picks.provider = hit.first.id
        picks.model = hit.second.id
        if (picks.effort != null && picks.effort !in menus.efforts()) picks.effort = null
        input.text.clear()
        redraw()
        tell(words(R.string.chat_slash_commands_model_set, hit.second.label))
    }

    private fun setEffort(level: String) {
        val levels = menus.efforts()
        val wanted = level.lowercase()
        if (wanted == "default" || wanted == "auto") {
            picks.effort = null
            input.text.clear()
            redraw()
            return tell(words(R.string.chat_slash_commands_effort_default))
        }
        val hit = levels.firstOrNull { it.lowercase() == wanted || menus.effortLabel(it).lowercase() == wanted }
            ?: return say(words(R.string.chat_slash_commands_no_effort_match, level, levels.joinToString(", ")))
        picks.effort = hit
        input.text.clear()
        redraw()
        tell(words(R.string.chat_slash_commands_effort_set, menus.effortLabel(hit)))
    }

    private fun status(): String {
        val (provider, model) = menus.current()
        val modelLabel = if (opening && picks.auto) words(R.string.chat_words_auto_label) else Catalog.label(provider, model) ?: provider
        return listOf(
            words(R.string.chat_slash_commands_title_status),
            "${words(R.string.shared_model)}: $modelLabel",
            "${words(R.string.chat_words_reasoning_effort)}: ${picks.effort?.let(menus::effortLabel) ?: menus.defaultEffort()}",
            "${words(R.string.chat_slash_commands_mode)}: ${menus.modeLabel(picks.mode)}",
        ).joinToString("\n")
    }

    // ---- The `/` and `@` lists over the box.

    private fun refreshLists() {
        val text = input.text?.toString() ?: return
        val caret = input.selectionStart
        if (caret != input.selectionEnd) return popover.hide()
        ComposerText.slashTyping(text, caret)?.let { return showCommands(it) }
        ComposerText.mentionAt(text, caret)?.let { return showMentions(it) }
        popover.hide()
    }

    private fun showCommands(word: String, help: Boolean = false) {
        loadCommands()
        val theirs = commands.map { it.name }
        val ours = LocalCommand.matching(word).filter { it.word !in theirs }.map { command ->
            ComposerPopover.Item("/${command.word}${hintOf(command)?.let { " $it" }.orEmpty()}", describe(command), mono = true) { take("/${command.word} ") }
        }
        val agents = commands.filter { it.name.contains(word, ignoreCase = true) }.map { command ->
            ComposerPopover.Item("/${command.name}${command.hint?.let { " $it" }.orEmpty()}", command.description, mono = true) { take("/${command.name} ") }
        }
        val items = ours + agents
        if (items.isEmpty()) return popover.hide()
        popover.show(words(R.string.chat_chat_command_popover_commands), items, if (help) words(R.string.chat_slash_commands_in_this_chat) else null)
    }

    private fun describe(command: LocalCommand): String? =
        when (command) {
            LocalCommand.HELP -> R.string.chat_slash_commands_help
            LocalCommand.MODEL -> R.string.chat_slash_commands_model
            LocalCommand.EFFORT -> R.string.chat_slash_commands_effort
            LocalCommand.PLAN -> R.string.chat_slash_commands_plan
            LocalCommand.STATUS -> R.string.chat_slash_commands_status
            LocalCommand.CLEAR -> R.string.chat_slash_commands_clear
            LocalCommand.STOP -> R.string.chat_slash_commands_stop
            else -> null
        }?.let(::words)

    private fun hintOf(command: LocalCommand): String? =
        when (command) {
            LocalCommand.MODEL -> R.string.chat_slash_commands_hint_model
            LocalCommand.EFFORT -> R.string.chat_slash_commands_hint_effort
            LocalCommand.PLAN -> R.string.chat_slash_commands_hint_plan
            else -> null
        }?.let(::words)

    // The agent's own commands, read once per provider the box sends to.
    private fun loadCommands() {
        val provider = menus.current().first
        if (commandsOf == provider) return
        commandsOf = provider
        Calls.send(Request.Commands(RequestCommandsInner(provider))) { outcome ->
            if (outcome is Outcome.Commands && commandsOf == provider) {
                commands = outcome.content.commands
                if (popover.shown) refreshLists()
            }
        }
    }

    private fun take(words: String) {
        input.setText(words)
        input.setSelection(words.length)
    }

    // `@` lists the settings first, as the web's does, then the files the typed part names.
    private fun showMentions(mention: ComposerText.Mention) {
        val query = mention.query
        val settings = settings().filter { query.isEmpty() || it.label.lowercase().contains(query.lowercase()) }.map { setting ->
            ComposerPopover.Item(setting.label, setting.value, setting.icon) {
                drop(mention)
                setting.open()
            }
        }
        val searched = found?.takeIf { it.first == query }
        if (query.length >= MIN_SEARCH && searched == null) search(query)
        val files = searched?.second.orEmpty().map { path ->
            ComposerPopover.Item(path.substringAfterLast('/'), path.substringBeforeLast('/', "").ifEmpty { null }, mono = true) { pickFile(mention, path) }
        }
        val note = when {
            query.length < MIN_SEARCH -> words(R.string.chat_chat_mention_popover_keep_typing_to_search)
            searched != null && files.isEmpty() && settings.isEmpty() -> words(R.string.chat_chat_mention_popover_nothing_matches, query)
            else -> null
        }
        popover.show(words(R.string.chat_chat_mention_popover_mention_file_change_setting), settings + files, note)
    }

    private class Setting(val label: String, val value: String, val icon: Int, val open: () -> Unit)

    private fun settings(): List<Setting> {
        val (provider, model) = menus.current()
        val auto = opening && picks.auto
        return listOfNotNull(
            Setting(menus.title(Control.ROLE), menus.value(Control.ROLE), R.drawable.ic_users) { menus.role() },
            Setting(menus.title(Control.PLACEMENT), menus.value(Control.PLACEMENT), R.drawable.ic_desktop) { menus.placement(true) }.takeIf { opening },
            Setting(words(R.string.shared_model), if (auto) words(R.string.chat_words_auto_label) else Catalog.label(provider, model) ?: provider, R.drawable.ic_sparkles) { menus.model(opening) },
            Setting(words(R.string.chat_composer_quick_pick_effort), picks.effort?.let(menus::effortLabel) ?: menus.defaultEffort(), R.drawable.ic_bolt) { menus.effort() }.takeUnless { auto },
            Setting(words(R.string.chat_composer_quick_pick_send_later), words(R.string.chat_composer_quick_pick_now), R.drawable.ic_clock) { menus.later(::book) },
            Setting(menus.title(Control.LAND), words(if (picks.lands == true) R.string.chat_composer_quick_pick_land_on else R.string.chat_composer_quick_pick_land_off), R.drawable.ic_land) { menus.land() }.takeIf { opening },
        )
    }

    // Asked a moment after the last keystroke, so a word typed fast is one search; an answer for older words is dropped.
    private fun search(query: String) {
        searching?.let(main::removeCallbacks)
        searching = Runnable {
            Calls.send(Request.FindFiles(RequestFindFilesInner(query))) { outcome ->
                found = query to ((outcome as? Outcome.Files)?.content?.paths ?: emptyList())
                if (popover.shown) refreshLists()
            }
        }.also { main.postDelayed(it, SEARCH_DELAY) }
    }

    private fun drop(mention: ComposerText.Mention) {
        val (text, caret) = ComposerText.replaceMention(input.text.toString(), mention, input.selectionStart, "")
        input.setText(text)
        input.setSelection(caret)
    }

    private fun pickFile(mention: ComposerText.Mention, path: String) {
        val (text, caret) = ComposerText.replaceMention(input.text.toString(), mention, input.selectionStart, ComposerText.fileMention(path))
        input.setText(text)
        input.setSelection(caret)
    }

    // ---- Dictation and drafts.

    // Android's own speech recognizer, its words put where the caret is. Not the web's hands-free talk: one utterance.
    private fun dictate() {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PROMPT, input.hint)
        try {
            dictation.launch(intent)
        } catch (_: ActivityNotFoundException) {
            say(words(R.string.chat_composer_voice_failed))
        }
    }

    private fun insert(heard: String) {
        val start = minOf(input.selectionStart, input.selectionEnd).coerceAtLeast(0)
        val end = maxOf(input.selectionStart, input.selectionEnd).coerceAtLeast(0)
        val text = input.text
        val spaced = if (start > 0 && !text[start - 1].isWhitespace()) " $heard" else heard
        text.replace(start, end, spaced)
        input.setSelection(start + spaced.length)
    }

    private fun readDraft() {
        val asked = agent
        Calls.send(Request.Draft(RequestDraftInner(asked))) { outcome ->
            val text = (outcome as? Outcome.Draft)?.content?.text ?: return@send
            if (agent == asked && input.text.isEmpty() && text.isNotEmpty()) {
                kept = text
                draft = text
            }
        }
    }

    private fun keepDraft() {
        val text = input.text.toString()
        if (text == kept) return
        kept = text
        Calls.send(Request.KeepDraft(RequestKeepDraftInner(agent, text)))
    }

    private fun words(id: Int, vararg args: Any): String = context.getString(id, *args)

    /** The field, telling the box when its caret moves: an `@` list follows the caret, not only the typing. */
    private class Field(context: Context) : EditText(context) {
        var moved: (() -> Unit)? = null

        override fun onSelectionChanged(selStart: Int, selEnd: Int) {
            super.onSelectionChanged(selStart, selEnd)
            moved?.invoke()
        }
    }

    private companion object {
        const val FIELD = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        /** How long the box waits after a keystroke before keeping the draft. */
        const val DRAFT_DELAY = 400L
        const val SEARCH_DELAY = 150L
        /** The fewest characters a file search starts at, as the web's. */
        const val MIN_SEARCH = 2
    }
}
