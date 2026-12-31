package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognizerIntent
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import dev.intentic.app.R
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CommandChoice
import dev.intentic.app.core.Core
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.DraftWords
import dev.intentic.app.core.Event
import dev.intentic.app.core.OutcomeSealInner
import dev.intentic.app.core.LinkState
import dev.intentic.app.core.NextMessage
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.core.RequestCommandsInner
import dev.intentic.app.core.RequestDraftInner
import dev.intentic.app.core.RequestFindFilesInner
import dev.intentic.app.core.RequestKeepDraftInner
import dev.intentic.app.core.RequestNewTopicInner
import dev.intentic.app.core.RequestParkDraftInner
import dev.intentic.app.core.RequestRenameInner
import dev.intentic.app.core.RequestSessionFactsInner
import dev.intentic.app.core.RequestTakeDraftInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SendOptions
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.newagent.Ask
import dev.intentic.app.newagent.NewAgent
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.LowColumn
import dev.intentic.app.ui.Ui
import dev.intentic.app.usage.UsageSheet
import dev.intentic.app.web.WebActivity

/**
 * What the person writes into the conversation, the phone form of the web's composer (`ChatPane.vue`'s box, the
 * approved mock's `.composer`): staged files over a field that grows to six lines, and under it a row of 42dp presses
 * as the web's narrow composer draws them: the model as its provider's mark, with its name while there is room for one,
 * its effort as rungs, then at the far end the choices set for this message as glyphs (who reads a new conversation among
 * them), Attach, More, and the presses of [RowEnd]: dictation or Send in the corner, Stop before it, and before both,
 * while there is something written, Draft, which keeps it here unsent. Holding Send picks when it goes, as More does. Words sent while a run is live steer it (the agent reads them between its tool calls), and those written under a
 * card that waits answer it ([intent]). Typing `/` lists
 * the commands and `@` the settings and the workspace's files. The core keeps the draft per conversation, words and
 * files, in step with the person's other devices: what one of them writes shows here, and the other way round. Only
 * the model's name gives way to what else the row holds ([ToolRow]).
 *
 * The one composer for every place a message is written ([Form]): the conversation's, on its tray at the screen's
 * foot; the New agent sheet's (redesign area 6), where the sheet is the face, the staged files are the mock's larger
 * `.att` rows, and a first message's choices (who reads it, how its work lands, any other set) are worded pills the
 * sheet holds over the words ([labels]) rather than glyphs in the row; and the assistant-only shell's, the conversation's without its picks: the sandbox
 * chooses there what runs, how hard and where, and refuses this access anything else (`ChatPane.vue`, for a guest).
 */
@SuppressLint("ViewConstructor")
class Composer(
    private val activity: ComponentActivity,
    private val ui: Ui,
    private val send: (Composed) -> Unit,
    private val stop: () -> Unit,
    private val form: Form = Form.CONVERSATION,
) : LinearLayout(activity) {
    /** Where the composer is drawn: a conversation's foot, the New agent sheet over the board, or the assistant's foot. */
    enum class Form { CONVERSATION, SHEET, ASSISTANT }

    private val sheet = form == Form.SHEET
    private val assistant = form == Form.ASSISTANT
    private val picks = Picks()
    private val menus = ComposerMenus(activity, ui, picks, ::redraw)
    private val attachments = Attachments(activity, ui, ::filesChanged, ::say, big = sheet)
    private val main = Handler(Looper.getMainLooper())

    /** What some `/` commands ask of the conversation the box stands under; null where it stands under none. */
    interface Chat {
        /** The agent's last words, as they were written; null where it has said none. */
        fun lastReply(then: (String?) -> Unit)
        fun openWhole()
    }

    var chat: Chat? = null

    private var agent: String? = null
    private var fresh: Boolean? = null
    private var turn: Boolean? = null
    private var waiting = false
    private var override: CharSequence? = null
    // What Send does with the words when a card waits on them, for TalkBack; null while they are a message.
    private var answering: CharSequence? = null
    // Send pressed while a file was still on its way: made again by itself once the file is in the workspace.
    private var owed: (() -> Unit)? = null
    private var seal: OutcomeSealInner? = null
    private var commands: List<CommandChoice> = emptyList()
    private var commandsOf: String? = null
    private var found: Pair<String, List<String>>? = null
    // What the core was last told this box holds, or last said: an edit is told against it.
    private var kept = NOTHING
    // Why the sandbox would not take the message those words were, until they are changed.
    private var turnedAway: String? = null
    // The box holds an earlier message, being edited, or a fork's first one: the unsent words stay kept and come back
    // after it.
    private var aside = false
    // A KeepDraft on its way to the core, and what waits for the last of them: the core takes requests side by side, and a
    // box kept after it was parked would come back as a second draft.
    private var keeping = 0
    private var settled: (() -> Unit)? = null
    // What a new agent starts on, as last worked out: the choices are the reader's own once they are any other.
    private var started = Picks()
    // The choices a fork's own stand in for, back once it is sent or let go.
    private var picksAside: Picks? = null
    // The conversation the box is a fork of.
    private var forked: String? = null
        set(value) {
            field = value
            menus.fork = value != null
        }
    private var openIn: String? = null

    // The open sandbox's words, which its hint, its menus and the reader's press on Send say.
    private var vocabulary = AppState.snapshot.words
    private var watching: AutoCloseable? = null
    private var listening: AutoCloseable? = null

    /** The conversation has not had its first message: that message carries where it runs, starts and lands. */
    private val opening: Boolean get() = !assistant && (fresh ?: (agent == null))

    private val notice = ui.text("", Ui.Type.META, R.color.danger).apply {
        visibility = View.GONE
        setPadding(ui.dp(4), 0, ui.dp(4), ui.dp(6))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val standingLine = StandingLine(ui, connect = { menus.connect() }, sendAnyway = { submit(anyway = true) }, place = {
        menus.room.press()
        redraw()
    })
    // When the words in the box go instead of now ([standing]); null where they go now.
    private var goesAt: Long? = null
    private val due = Runnable { refreshSend() }
    private val next = NextStarts()
    private val popover = ComposerPopover(ui)
    private val input = Field(activity).apply {
        inputType = FIELD
        // Enter is a new line on a phone; only Send sends.
        imeOptions = EditorInfo.IME_FLAG_NO_ENTER_ACTION or Ui.IN_PLACE
        maxLines = LINES
        minimumHeight = ui.dp(48)
        ui.style(this, Ui.Type.COMPOSER)
        setTextColor(ui.color(R.color.content))
        setHintTextColor(ui.color(R.color.subtle))
        background = null
        // The sheet's words sit straight on it (the mock's `.ctext.big`, 2 in from the sides); the tray's are inset.
        if (sheet) {
            // From the top, one line in the middle of its height: in large type the question takes two, and what is
            // written then starts where the question did.
            gravity = Gravity.TOP
            setPadding(ui.dp(2), ((ui.dp(48) - lineHeight) / 2).coerceAtLeast(ui.dp(2)), ui.dp(2), 0)
        } else {
            setPadding(ui.dp(17), ui.dp(13), ui.dp(17), ui.dp(4))
        }
    }
    private val pills = ui.row()

    /** The sheet's worded pills (the mock's `.pills`), which it places over the words, after where the agent goes. */
    val labels: LinearLayout = ui.row()
    // The row's presses are the mock's 42dp squares, and the target of each is a finger's 48 all the same, as far as the presses
    // beside it leave room: up into the room over the row and down into the room under it, and sideways into the gap
    // before it, or into the empty room at the row's ends. More, between two others, stays 44 wide, and so does Attach
    // after a conversation's choices (AccessibilityTest names both).
    private val short = ui.dp(TARGET) - ui.dp(TOOL)
    private val gap = ui.dp(TOOL_GAP)
    private val above = short / 2
    private fun reach(left: Int = gap, right: Int = 0) = Rect(left, above, right, short - above)

    /** How far the row's targets reach under what it shows, px: room its holder already leaves there, in the sheet. */
    val under: Int get() = short - above

    // The model, as its provider's mark in the link's ink (the web's ProviderLogo, `text-link`); a press opens the picker.
    // The sheet's is 36 wide, as the mock's `.cbtn.model`.
    private val modelReach = reach(left = ui.dp(TARGET) - ui.dp(if (sheet) MODEL_SHEET else TOOL) - gap, right = gap)
    private val modelPress = ModelPress(ui, modelReach, ui.dp(if (sheet) MODEL_SHEET else TOOL)).apply { setOnClickListener { menus.model(opening) } }
    // Its effort, as rungs; a press opens the effort sheet, as the web's meter does on a touch pointer.
    private val rungs = ComposerRungs(ui, reach(left = 0)).apply {
        isClickable = true
        setOnClickListener { menus.effort(opening) }
    }
    private var chipsShown: Any? = null
    // Nothing stands before it but a conversation's choices.
    private val attachReach = reach(left = if (form == Form.CONVERSATION) gap else short)
    private val attach = tool(ui.icon(R.drawable.ic_attach, R.color.muted), words(R.string.chat_chat_pane_attach_files), attachReach) { attachments.open() }
    // The sheet shows where the agent runs and how its work lands itself: More holds the rest.
    private val elsewhere = if (sheet) setOf(Control.PLACEMENT, Control.LAND) else emptySet()
    private val more = tool(ui.icon(R.drawable.ic_tune, R.color.muted), words(vocabulary.moreSettings), reach()) {
        menus.more(
            opening,
            later = ::book.takeIf { bookable },
            draft = ::setAside.takeIf { draftable },
            dictate = ::dictate.takeIf { staged },
            elsewhere = elsewhere,
        )
    }
    // The presses at the row's end (the mock's `.cbtn`), each where it can be learned ([RowEnd]): the corner is the
    // reader's words, dictation while the box is empty and Send (the fill's plate, an arrow up) once there are some, and
    // the place before it is Stop while a turn runs. Before both stands Draft, in words, as nothing else in the row says
    // that what is written can wait here; More has dictation while there are some. Each face is made once; changing state
    // repaints.
    private val endReach = reach(right = short - gap)
    private val mic = Action(R.drawable.ic_mic, R.color.muted, null, R.string.chat_composer_voice_dictate)
    private val sendFace = Action(R.drawable.ic_arrow_up, R.color.fill_content, R.color.primary_fill, R.string.ui_action_send)
    private val laterFace = Action(R.drawable.ic_clock, R.color.fill_content, R.color.primary_fill, R.string.chat_send_later_title)
    private val steerFaces = Vocabulary.entries.associateWith { Action(R.drawable.ic_arrow_up, R.color.fill_content, R.color.primary_fill, it.steer) }
    private val stopFace = Action(R.drawable.ic_pause, R.color.accent, R.color.primary_tint, R.string.chat_composer_intent_stop_turn)
    private val go = Press()
    private val beside = Press().apply { show(stopFace) }
    private val putBy = ui.text(words(R.string.agents_agent_status_draft), Ui.Type.BUTTON.weighted(500)).apply {
        gravity = Gravity.CENTER
        maxLines = 1
        setPadding(endReach.left + ui.dp(DRAFT_SIDE), endReach.top, endReach.right + ui.dp(DRAFT_SIDE), endReach.bottom)
        background = ui.press(ui.surface(R.color.button_boring, TOOL_RADIUS.toInt()), TOOL_RADIUS, endReach)
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, endReach.top + ui.dp(TOOL) + endReach.bottom)
        contentDescription = words(R.string.chat_drafts_keep)
        isClickable = true
        isFocusable = true
        setOnClickListener { setAside() }
    }

    /** One of the two places at the row's end, wearing the face of what it does now. */
    private inner class Press : android.widget.ImageView(activity) {
        var action: Action? = null
            private set
        private val presses = PlacePresses(DOUBLE_TAP)

        init {
            scaleType = ScaleType.CENTER
            setPadding(endReach.left, endReach.top, endReach.right, endReach.bottom)
            layoutParams = LayoutParams(endReach.left + ui.dp(TOOL) + endReach.right, endReach.top + ui.dp(TOOL) + endReach.bottom)
            setOnClickListener {
                if (!presses.takes(action, SystemClock.uptimeMillis())) return@setOnClickListener
                when (action) {
                    mic -> dictate()
                    stopFace -> stop()
                    else -> submit()
                }
            }
        }

        fun show(next: Action, said: CharSequence = next.said) {
            if (next !== action) {
                action = next
                setImageDrawable(next.glyph)
                background = next.ground
            }
            if (contentDescription != said) contentDescription = said
        }
    }

    private inner class Action(icon: Int, ink: Int, plate: Int?, label: Int) {
        val glyph = ui.icon(icon, ink)
        // The mock's `.cbtn`: a 42dp square, 13 round; no plate, a plain press.
        val ground = plate?.let {
            ui.press(GradientDrawable().apply {
                cornerRadius = ui.px(TOOL_RADIUS)
                setColor(ui.color(it))
            }, TOOL_RADIUS, endReach)
        } ?: ui.press(null, TOOL_RADIUS, endReach)
        val said = words(label)
    }

    // Registered without the activity's lifecycle, so the sheet's composer, built once the board's first frame is up,
    // can register too; let go of when the activity is destroyed.
    private val dictation = activity.activityResultRegistry.register("composer-dictate", ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@register
        val heard = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        if (heard.isNullOrBlank()) say(words(R.string.chat_composer_voice_failed)) else insert(heard)
    }.also { launcher ->
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) = launcher.unregister()
        })
    }

    // The words over their row of presses, or beside it ([low]).
    private val toolbar: ToolRow
    private val line: LinearLayout
    private var low = false
    private var tight = false

    private val keep = Runnable { keepDraft() }
    private var searching: Runnable? = null

    init {
        orientation = VERTICAL
        clipChildren = false
        clipToPadding = false
        addView(notice)
        addView(ui.spaced(standingLine, bottom = 8))
        addView(ui.spaced(popover, bottom = 8))
        // The set choices take the room between the model's presses and the rest, against the far end (the web's
        // `ml-auto` group), and scroll sideways rather than break the row. In the sheet they are its pills instead, and
        // the room is left empty (the mock's `.grow`).
        val scroller = HorizontalScrollView(activity).apply {
            isHorizontalScrollBarEnabled = false
            if (!sheet) addView(pills, android.widget.FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.END or Gravity.CENTER_VERTICAL))
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        // The mock's `.ctools`: 8 in from the sides, 4 under the words and 8 above the box's foot, 2 between presses; the
        // sheet's is flush, 6 past its padding on either side. That is where what they show stands: their targets reach
        // into it all.
        val presses = if (assistant) listOf(scroller, attach, putBy, beside, go) else listOf(modelPress, rungs, scroller, attach, more, putBy, beside, go)
        toolbar = ToolRow(ui, modelPress.takeUnless { assistant }, putBy, pills.takeUnless { sheet }, presses).apply {
            if (!sheet) setPadding(ui.dp(8) - (if (assistant) 0 else modelReach.left), ui.dp(4) - above, ui.dp(8) - endReach.right, ui.dp(8) - under)
            (scroller.layoutParams as LayoutParams).marginEnd = gap - attachReach.left
            // Stop and Send are both plates, and opposites: apart enough that a thumb after one never lands on the other.
            for (press in listOf(putBy, beside)) (press.layoutParams as LayoutParams).marginEnd = ui.dp(SIDE_GAP) - endReach.right - endReach.left
        }
        // When it goes, held behind Send as the web keeps it on Send's caret; More lists it too, for who never holds.
        go.setOnLongClickListener { bookable.also { if (it) menus.later(opening, draft = ::setAside.takeIf { draftable }, book = ::book) } }
        go.isLongClickable = false
        if (sheet) {
            // The sheet is the face (the mock's `.sheet.compose`): its files, the words and the row, 12 apart.
            // Its row's targets run on past the words at either side, inside the line that holds them both.
            val near = ui.dp(SHEET_FLUSH) + modelReach.left
            val far = ui.dp(SHEET_FLUSH) + endReach.right
            line = ui.column().apply {
                setPadding(near, 0, far, 0)
                // The row stands in that room, its Send plate too. (2026-12-26) The plate was cut off at the words' edge.
                clipToPadding = false
                addView(input, gapped(0))
                addView(toolbar, gapped(SHEET_GAP).apply {
                    topMargin -= above
                    marginStart = -near
                    marginEnd = -far
                })
            }
            addView(attachments.strip, gapped(0))
            addView(line, gapped(0).apply {
                marginStart = -near
                marginEnd = -far
            })
            (attachments.strip.layoutParams as LayoutParams).bottomMargin = ui.dp(SHEET_GAP)
        } else {
            // The room's ground shows round the tray (Ui.ground); the tray's drop falls into this padding.
            setPadding(ui.dp(10), ui.dp(8), ui.dp(10), ui.dp(14))
            line = ui.column(input, toolbar)
            addView(ui.column(attachments.strip, line).apply {
                background = ui.composerFace()
            })
        }
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                // What was said of the words before (a refusal, a command's answer) is not true of these, nor is a Send.
                owed = null
                say(null)
                changed()
                refreshLists()
            }
        })
        // A picture out of the keyboard or the clipboard is a file like any other; words pasted with it stay words.
        ViewCompat.setOnReceiveContentListener(input, arrayOf("image/*")) { _, payload ->
            val split = payload.partition { it.uri != null }
            split.first?.let { pictures ->
                val clip = pictures.clip
                attachments.share((0 until clip.itemCount).map { clip.getItemAt(it).uri }, null, held = payload)
            }
            split.second
        }
        input.moved = ::refreshLists
        redraw()
        refreshSend()
        if (!assistant) {
            start()
            menus.loadModels(::listed)
            readSeal()
            readLanding()
        }
    }

    // The list was read, or could not be: a new agent starts on what it says.
    private fun listed() {
        start()
        redraw()
    }

    // The model a new agent starts on, until one is picked for it ([StartingModel]).
    private fun start() {
        if (!sheet || picksAside != null || picks.account != null || picks.next() != started) return
        val start = menus.starting() ?: return
        if (start == started) return
        picks.provider = start.provider
        picks.model = start.model
        picks.auto = start.auto
        picks.effort = start.effort
        picks.loop = start.loop
        picks.thinking = start.thinking
        started = picks.next()
    }

    /** Called as the words or the files change, for a card that says whether they go with its answer, or a line that shows them. */
    var written: (() -> Unit)? = null

    /** What waits here unsent, in one line's worth: the words, or the first file's name where there are none. */
    val unsent: String get() = draft.ifBlank { attachments.first.orEmpty() }

    /** The box, for a sheet that grows out of the line its words stood in. */
    val box: EditText get() = input

    /** The press at the row's end, the mic of an empty box, where that line had its own. */
    val corner: View get() = go

    /** The rest of what shows, from the first to come into sight as the sheet grows to the last. */
    val rest: List<View> get() = listOf(notice, attachments.strip, modelPress, rungs, attach, more, putBy, beside).filter { it.visibility == View.VISIBLE }

    // The words or the files: Send follows at once, the draft once typing pauses.
    private fun changed() {
        refreshSend()
        written?.invoke()
        main.removeCallbacks(keep)
        main.postDelayed(keep, DRAFT_DELAY)
    }

    // A file staged, in the workspace, refused or removed. A Send pressed meanwhile waits for the last of them.
    private fun filesChanged() {
        val send = owed
        if (send != null && !attachments.uploading) {
            owed = null
            say(null)
            changed()
            send()
        } else {
            changed()
        }
    }

    private fun gapped(top: Int): LayoutParams =
        LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = ui.dp(top) }

    // Whether a new conversation here can be private, and starts so: the sandbox's, so read again on another.
    private fun readSeal() {
        Calls.send(Request.Seal) { outcome ->
            if (outcome is Outcome.Seal) {
                seal = outcome.content
                chipsShown = null
                redraw()
            }
        }
    }

    // How the open sandbox lands a new agent's work, for the sheet's pill: a conversation's is its session sheet's.
    private fun readLanding() {
        if (sheet) menus.loadLanding(::redraw)
    }

    // A fork goes on with its source's work, so it is held where that is, and run as that is, with its first message (the
    // web's `seedFork`): its pill says so.
    private fun runsAs(source: String) {
        Calls.send(Request.SessionFacts(RequestSessionFactsInner(source))) { outcome ->
            val facts = (outcome as? Outcome.SessionFacts)?.content?.facts
            if (facts == null || forked != source) return@send
            picks.loop = picks.loop ?: facts.harness
            picks.thinking = picks.thinking ?: facts.thinking
            picks.fast = picks.fast ?: facts.fast
            if (facts.autoLand == false && picks.lands == null) picks.lands = false
            redraw()
        }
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
        session = null
        menus.agent = id
        val card = AppState.snapshot.board?.firstOrNull { it.id == id }
        menus.runs = Runs.of(card)
        commandsOf = null
        redraw()
        readDraft()
    }

    // Its session as last read, which says how its next turn runs.
    private var session: SessionFacts? = null

    /** The conversation's session was read. */
    fun session(read: SessionFacts?) {
        session = read
        val runs = Runs.of(AppState.snapshot.board?.firstOrNull { it.id == agent }, read)
        if (runs == menus.runs) return
        menus.runs = runs
        redraw()
    }

    /** Whether the conversation has had its first message, for a screen that opens one before anything was said. */
    fun opened(started: Boolean) {
        fresh = !started
        redraw()
    }

    /**
     * What the empty box says instead of its own hint while a card waits ("Pick above…"), and [answers], what Send is
     * then: the words answer the card, now, so no time is offered for them. Null gives the box its own back.
     */
    fun intent(hint: CharSequence?, answers: CharSequence? = null) {
        override = hint
        answering = answers
        refreshSend()
        refreshHint()
    }

    /** The staged files that are in the workspace, by their path there. */
    val files: List<String> get() = attachments.paths

    /** Whether what is in the box is for the agent now, so a press over it that answers takes it along (the web's `rides`). */
    val rides: Boolean get() = staged && !aside && ComposerText.slash(input.text.toString().trim()) == null

    /** Sends what is in the box, as its own press does. */
    fun go() = submit()

    // Whether a time can be picked for what the box holds: there is something to send, and it answers no card.
    private val bookable: Boolean get() = staged && answering == null && owed == null
    // Whether it can wait here unsent: it is no answer to a card, nor an earlier message being changed, nor a fork's first.
    private val draftable: Boolean get() = staged && answering == null && !aside
    private val staged: Boolean get() = input.text.isNotBlank() || attachments.any

    /** The model picker, from a press outside the composer (a notice that says another model can go on). */
    fun pickModel() = menus.model(opening)

    /** The page where a model is connected. */
    fun connectModel() = menus.connect()

    // Told on every Rows event, so it changes the views only when the state does: setting a label lays the whole screen
    // out again, sixty times a second while a turn streams.
    fun live(running: Boolean) {
        if (turn == running) return
        turn = running
        menus.live = running
        refreshSend()
        refreshHint()
    }

    fun busy(waiting: Boolean) {
        this.waiting = waiting
        refreshSend()
    }

    /** What the next message starts from, as the sandbox says it; null where there is no choice. */
    fun starts(says: NextMessage?) {
        next.says = says
        drawChips()
    }

    /** The message went, or waits under the rows until it can ([WaitingView]). */
    fun sent() {
        next.asked = null
        attachments.clear()
        if (aside) {
            edited()
        } else {
            input.text.clear()
            main.removeCallbacks(keep)
            keepDraft()
        }
        popover.hide()
        say(null)
        if (fresh == true) fresh = false
        redraw()
    }

    /** The message was refused: its words are unsent ones now, an edited message's beside what was unsent before it. */
    fun refused(why: String) {
        if (aside) {
            aside = false
            kept = NOTHING
            keepDraft()
        }
        say(why)
    }

    /** An earlier message in the box, to be changed and sent again: what was unsent waits until [edited]. */
    fun edit(message: String) {
        keepDraft()
        aside = true
        attachments.hold(emptyList())
        draft = message
    }

    /** The edit is over, sent or let go: the unsent words are back in the box. */
    fun edited() {
        aside = false
        show(kept, turnedAway)
        refreshSend()
    }

    /**
     * The first message of a fork of conversation [of] in the box: [words], the one it asks differently, or nothing yet. It
     * starts on what [source], its card, runs, as the web's fork does. What was unsent, and what was chosen for it, waits
     * until [forkOver].
     */
    fun fork(of: String, words: String?, source: BoardCard?) {
        edit(words.orEmpty())
        forked = of
        if (picksAside == null) picksAside = picks.copy()
        val runs = Runs.of(source)
        val provider = runs.provider ?: Catalog.providerOf(runs.model)?.id
        picks.become(picksAside?.next() ?: Picks())
        if (provider != null) {
            picks.auto = false
            picks.provider = provider
            picks.model = runs.model
            picks.effort = runs.effort
            picks.loop = null
            picks.thinking = null
        }
        runsAs(of)
        redraw()
    }

    /** The fork was sent or let go. [keep] leaves its words in the box, unsent ones now beside those from before it. */
    fun forkOver(keep: Boolean) {
        picksAside?.let(picks::become)
        picksAside = null
        forked = null
        if (keep) {
            aside = false
            kept = NOTHING
            keepDraft()
        } else {
            edited()
        }
        redraw()
    }

    /** What Draft does where the box is not what keeps it: the New agent sheet's, which parks the words on the board. */
    var drafted: (() -> Unit)? = null

    // Draft: what is written stays, and says so. A conversation keeps it in its own box; a new agent's is a draft of its own.
    private fun setAside() {
        val parks = drafted
        if (parks == null) {
            leave()
            return tell(words(R.string.chat_drafts_kept))
        }
        if (attachments.uploading) {
            owed = ::setAside
            tell(words(R.string.chat_composer_intent_refusal_uploading))
            return refreshSend()
        }
        if (attachments.failed) return say(words(R.string.chat_composer_intent_refusal_upload_failed))
        parks()
    }

    /**
     * What the box holds kept as a draft of its own, beside any others, and the box empty for the next one; [then] with
     * why it could not be, and it is all back in the box.
     */
    fun park(then: (failed: String?) -> Unit) {
        val was = kept
        val now = held()
        val taken = Taken(input.text.toString(), attachments.takeAll(), picks.copy())
        kept = NOTHING
        input.text.clear()
        main.removeCallbacks(keep)
        picks.become(picks.next())
        menus.roomOver()
        redraw()
        val park = {
            Calls.send(Request.ParkDraft(RequestParkDraftInner(was = was, words = now))) { outcome ->
                val why = (outcome as? Outcome.Failed)?.content?.message
                if (why == null) done(taken) else giveBack(taken, why)
                then(why)
            }
        }
        if (keeping == 0) park() else settled = park
    }

    /** One of the drafts kept ([park]) back in the box, to be written on; what the box held is kept in its place. */
    fun writeOn(draft: String) {
        main.removeCallbacks(keep)
        keepDraft()
        val take = {
            Calls.send(Request.TakeDraft(RequestTakeDraftInner(draft))) { outcome ->
                when (outcome) {
                    is Outcome.Draft -> show(outcome.content.words, outcome.content.refused)
                    is Outcome.Failed -> say(outcome.content.message)
                    else -> Unit
                }
            }
        }
        if (keeping == 0) take() else settled = take
    }

    /** Nothing written, no file staged. */
    val blank: Boolean get() = !staged

    fun say(message: String?) = note(message, R.color.danger)

    /** Words, files or a start by voice handed over from outside (a share, a shortcut): in the box, never sent by themselves. */
    fun take(ask: Ask) {
        ask.fresh?.let { fresh ->
            picks.fromBranch = null
            picks.fromCopy = fresh.of
            picks.fresh = fresh
            picks.actsAs = fresh.actsAs
            redraw()
        }
        ask.words?.let(::add)
        // After the words, which put away what was said over the ones before.
        if (ask.fresh?.afterTurn == true) tell(words(R.string.agents_fresh_session_starts_after_turn))
        // What a person writes about something shared is a line of its own: typed on, it ran into the shared link.
        if (ask.shared && ask.words != null) draft += "\n"
        if (ask.files.isNotEmpty()) stage(ask.files, ask.from)
        // Dictation takes the screen at once; the box takes the caret for what it hears.
        if (ask.dictate) listen() else focusBox()
    }

    /** A fresh session nothing was written for is let go: the next new agent is on nobody's work. */
    fun freshOver() {
        if (picks.fresh == null) return
        picks.fresh = null
        picks.fromCopy = null
        picks.actsAs = null
        say(null)
        redraw()
    }

    /** Words added to the box after what it holds: shared from another app, or offered by a page. */
    fun add(words: String) {
        if (words.isBlank()) return
        draft = listOf(input.text.toString().trimEnd(), words).filter(String::isNotBlank).joinToString("\n")
    }

    /** Files shared from another app ([from], its name), staged and uploading at once as picked ones are. */
    fun stage(uris: List<Uri>, from: String?) = attachments.share(uris, from)

    /** The caret in the box and the keyboard up; once the window has focus, which a sheet opened on a cold start waits for. */
    fun focusBox() {
        input.requestFocus()
        input.setSelection(input.length())
        val show = { WindowCompat.getInsetsController(activity.window, input).show(WindowInsetsCompat.Type.ime()) }
        if (input.hasWindowFocus()) {
            show()
            return
        }
        input.viewTreeObserver.addOnWindowFocusChangeListener(object : android.view.ViewTreeObserver.OnWindowFocusChangeListener {
            override fun onWindowFocusChanged(hasFocus: Boolean) {
                if (!hasFocus) return
                input.viewTreeObserver.removeOnWindowFocusChangeListener(this)
                if (input.hasFocus()) show()
            }
        })
    }

    /** The keyboard down and the caret out of the box: the sheet closing. The draft is kept at once. */
    fun leave() {
        owed = null
        // Asked of the keyboard's own service: the window's insets controller drops a hide while the keyboard it asked for is
        // still on its way, which then came up over the board with no box to type in, and put the dock away.
        activity.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(input.windowToken, 0)
        input.clearFocus()
        popover.hide()
        main.removeCallbacks(keep)
        keepDraft()
    }

    /** Android's speech recognizer, its words into the box: the mic's press, and the Dictate shortcut. */
    fun listen() = dictate()

    /** What a sent message took with it, handed back if the send is refused ([giveBack]) or let go once it went ([done]). */
    class Taken internal constructor(val text: String, internal val files: List<Attachments.Staged>, internal val picks: Picks)

    /**
     * The box, its files and what was chosen for it emptied into a [Taken], for a send the screen makes itself (the
     * sheet's, which closes at once): the next new agent is not private, or another role, because this one was.
     */
    fun take(): Taken {
        val taken = Taken(input.text.toString(), attachments.takeAll(), picks.copy())
        input.text.clear()
        main.removeCallbacks(keep)
        keepDraft()
        popover.hide()
        say(null)
        picks.become(picks.next())
        menus.roomOver()
        redraw()
        return taken
    }

    /** A refused send's words, files and choices back in the box, ahead of anything written since, with why it was refused. */
    fun giveBack(taken: Taken, why: String?) {
        picks.become(taken.picks)
        redraw()
        receive(taken)
        say(why)
    }

    /** Words and files another composer held ([take]): what was chosen there was for a new agent, and stays behind. */
    fun receive(taken: Taken) {
        add(taken.text)
        attachments.putBack(taken.files)
    }

    /** What is chosen for the message, for a screen made again ([choose]): a new agent meant to be private stays so. */
    val chosen: String get() = picks.write()

    fun choose(kept: String?) {
        picks.become(Picks.read(kept))
        redraw()
    }

    /** A send that went: the copies of its files are let go. */
    fun done(taken: Taken) = attachments.forget(taken.files)

    /**
     * Another sandbox is open: what a first message picks there (where it runs, starts and acts as, the account, who
     * reads it, the models) is read again, and every staged file goes to its workspace. [carry] keeps the words in the
     * box as the new sandbox's draft (the sheet's own pick, after [letGo]), beside any that sandbox holds; otherwise the
     * box shows what is held for that sandbox.
     */
    fun sandboxChanged(carry: Boolean) {
        picks.runner = null
        picks.fromBranch = null
        picks.fromCopy = null
        picks.actsAs = null
        picks.account = null
        seal = null
        menus.forgetLanding()
        commandsOf = null
        found = null
        if (carry) kept = NOTHING else show(NOTHING, null)
        attachments.uploadAgain()
        main.removeCallbacks(keep)
        if (carry) keepDraft() else readDraft()
        // The one before's models: kept, a read this sandbox does not answer would never be owed again.
        Catalog.providers = emptyList()
        // Nor is what was picked for the one before this one's, which has its own.
        if (sheet) {
            picks.become(Picks(private = picks.private, lands = picks.lands))
            started = Picks()
            start()
            menus.roomAgain()
        }
        menus.loadModels(::listed)
        readSeal()
        readLanding()
        redraw()
    }

    /**
     * Reads again what a new agent starts from in the open sandbox: the models while none that can run is known, since a
     * first sign-in builds this before any sandbox answers, how its work lands, which the web can have switched since, and
     * whether another computer has more room for it.
     */
    fun catchUp() {
        if (!Catalog.runs()) menus.loadModels(::listed)
        readLanding()
        menus.askRoom()
    }

    /**
     * Gives up height where the sheet has none left (a keyboard, large type, a phone held sideways): the words scroll in
     * what remains, and the rows round them stay whole. Set while the parent measures, so nothing is asked to lay out.
     */
    fun tight(on: Boolean) {
        tight = on
        share()
    }

    /**
     * Next to no height left ([LowColumn]): the words and their presses stand on one line, two lines of words at most, so
     * that what is written, and what it answers, stay in sight over the keyboard.
     */
    fun low(on: Boolean) {
        if (on == low) return
        low = on
        toolbar.low = on
        line.orientation = if (on) HORIZONTAL else VERTICAL
        line.gravity = if (on) Gravity.CENTER_VERTICAL else Gravity.TOP
        input.maxLines = if (on) LOW_LINES else LINES
        (toolbar.layoutParams as LayoutParams).apply {
            width = if (on) LayoutParams.WRAP_CONTENT else LayoutParams.MATCH_PARENT
            if (sheet) {
                topMargin = if (on) 0 else ui.dp(SHEET_GAP) - above
                marginStart = if (on) ui.dp(SHEET_GAP) else -line.paddingLeft
            }
        }
        if (!sheet) {
            input.setPadding(ui.dp(17), ui.dp(if (on) 8 else 13), ui.dp(if (on) 8 else 17), ui.dp(if (on) 8 else 4))
            toolbar.setPadding(toolbar.paddingLeft, if (on) 0 else ui.dp(4) - above, toolbar.paddingRight, if (on) 0 else ui.dp(8) - under)
        }
        share()
    }

    // Who gives and takes: the words, of the height where the sheet is [tight] and of the line where they share it.
    private fun share() {
        (input.layoutParams as LayoutParams).apply {
            width = if (low) 0 else LayoutParams.MATCH_PARENT
            weight = if (low || tight) 1f else 0f
        }
        (line.layoutParams as LayoutParams).weight = if (tight) 1f else 0f
    }

    /** The open sandbox lets the words go, then [then] opens the one they go along to ([sandboxChanged]). */
    fun letGo(then: () -> Unit) {
        main.removeCallbacks(keep)
        tellCore(NOTHING) { then() }
    }

    /** The sheet's "where": the sandboxes (with several) and where in the open one it runs, as More's Where this runs. */
    fun where(sandboxes: List<SandboxRow>, open: String?, pick: (SandboxRow) -> Unit) = menus.placement(sandboxes, open, pick)

    /** What the next message is to run on, for one that waits already and goes now. */
    val options: SendOptions get() = compose("").options

    // What is in the way of a message going now, the assistant's reader left out: its accounts are not theirs.
    private val standing: SendStanding? get() = if (assistant || Catalog.unconnected) null else menus.standing(opening)

    /** When a message sent now should go instead: its account's allowance is spent until then. Null to send now. */
    val reopens: Long? get() = (standing as? SendStanding.Spent)?.until

    /** Asks when a message, or a turn that stopped, is to go: [change] for one with a time already, [from] when the allowance it waits for is back. */
    fun later(change: Boolean, from: Long? = null, book: (ComposerMenus.Later) -> Unit) = menus.later(opening, change, from, book = book)

    /** The sandbox's page where a model is connected. */
    fun connect() = menus.connect()

    /** Where the next agent runs, when a runner is picked rather than the sandbox itself. */
    val runsOn: String? get() = if (picks.set(Control.PLACEMENT)) menus.value(Control.PLACEMENT) else null

    /** Called with every redraw of the choices, for the sheet, which shows where it runs. */
    var choicesChanged: (() -> Unit)? = null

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
        // The core's own library loads with it, which a cold start leaves to its own thread.
        CoreStart.then { main.post { if (watching != null && listening == null) listening = Core.observe(::heard) } }
    }

    override fun onDetachedFromWindow() {
        watching?.close()
        watching = null
        listening?.close()
        listening = null
        owed = null
        main.removeCallbacks(keep)
        main.removeCallbacks(due)
        keepDraft()
        super.onDetachedFromWindow()
    }

    private fun seen(snapshot: Snapshot) {
        // A cold start's screen is up before the core has said which sandbox is open, whose words these are.
        if (snapshot.open != openIn) {
            openIn = snapshot.open
            readDraft()
        }
        if (snapshot.link is LinkState.Live) attachments.answering()
        if (snapshot.words != vocabulary) {
            vocabulary = snapshot.words
            chipsShown = null
            more.contentDescription = words(vocabulary.moreSettings)
            refreshSend()
            redraw()
        }
        // What the reader's agents run is where a new one starts while nothing was picked, and they come after the list.
        if (sheet && started == Picks() && !snapshot.board.isNullOrEmpty()) listed()
        val runs = Runs.of(snapshot.board?.firstOrNull { it.id == agent }, session)
        if (agent != null && runs != menus.runs) {
            menus.runs = runs
            redraw()
        }
        if (snapshot.usage != usage) {
            usage = snapshot.usage
            refreshSend()
        }
    }

    private var usage: List<ProviderUsage> = emptyList()

    // ---- The row under the words.

    private fun redraw() {
        refreshSend()
        if (!assistant) {
            drawModel()
            if (sheet) drawPills() else drawChips()
            refreshMore()
        }
        refreshHint()
        choicesChanged?.invoke()
    }

    // More stands while it holds something: a setting, or what can be done with the words in the box.
    private fun refreshMore() {
        more.visibility = if (staged || menus.waiting(opening, elsewhere).isNotEmpty()) View.VISIBLE else View.GONE
    }

    private fun drawModel() {
        val (provider, model) = menus.current()
        val auto = opening && picks.auto
        val offer = Catalog.provider(provider)
        val providerName = offer?.label ?: provider
        val label = if (auto) words(R.string.chat_words_auto_label) else Catalog.label(provider, model) ?: providerName
        val mark = if (auto) R.drawable.glyph_sparkles else ProviderMarks.drawable(offer?.mark ?: provider).takeIf { it != 0 } ?: R.drawable.glyph_sparkles
        modelPress.show(mark, label)
        modelPress.contentDescription = words(R.string.chat_chat_pane_provider_model, providerName, label)
        // Auto's ladder is its fallback model's, and the reading picks the effort itself: no rungs (ComposerEffort.vue).
        val ladder = if (auto) emptyList() else menus.efforts()
        val at = ComposerRungs.rung(ladder, menus.effortInForce(opening))
        rungs.show(ladder.size, at)
        rungs.contentDescription = words(R.string.chat_effort_meter_reasoning_effort2, ladder.getOrNull(at)?.let(menus::effortLabel) ?: menus.defaultEffort())
    }

    // The choices set for this message, each its glyph alone as the web's narrow composer draws them, and before the
    // first message who reads the conversation. Made again only when what they say changed.
    private fun drawChips() {
        val chips = picks.chips(opening, menus.landing != null).map { control -> control to menus.value(control) }
        val house = seal?.takeIf { opening && it.offered }
        val private = house?.let { picks.private ?: it.startsPrivate }
        val start = next.way(typed = staged, settled = startSettled)
        val shown = Triple(chips, private, start)
        if (chipsShown == shown) return
        chipsShown = shown
        pills.removeAllViews()
        // In words where the others are glyphs: it changes what Send does.
        if (start != null) {
            val label = words(NextStarts.label(start))
            pills.addView(pill(NextStarts.icon(start), label, "${words(R.string.chat_next_message_title)}: $label", if (next.asked == null) R.color.muted else R.color.link) {
                menus.starts(next) { redraw() }
            }.apply {
                // Its words alone, a press among the row's own as Draft is: the room is the model's name's.
                setCompoundDrawablesRelative(null, null, null, null)
                background = ui.press(null, TOOL_RADIUS)
                setPadding(ui.dp(4), 0, ui.dp(4), 0)
                (layoutParams as LayoutParams).marginEnd = 0
            })
        }
        chips.forEach { (control, value) ->
            pills.addView(tool(ui.icon(menus.icon(control), R.color.link), "${menus.title(control)}: $value", reach(left = 0)) { menus.open(control) })
        }
        if (house != null && private != null) {
            val said = words(if (private) R.string.chat_seal_private else R.string.chat_seal_shared)
            pills.addView(tool(ui.icon(if (private) R.drawable.ic_lock else R.drawable.ic_unlock, R.color.link), "${words(R.string.chat_seal_who)}: $said", reach(left = 0)) {
                menus.seal(house.startsPrivate)
            })
        }
    }

    // What the next message starts from is not a question: a turn runs, the box holds something other than the next message
    // or a command, or another provider was picked, which opens a session of its own.
    private val startSettled: Boolean
        get() = opening || turn == true || aside || answering != null || input.text.startsWith("/") || menus.runs.provider?.let { it != menus.current().first } == true

    // The sheet's pills (the mock's `.pills`): before the first message, who reads it and how its work lands, worded,
    // then any other choice set for it; where it runs is the sheet's own, before them. Made again only when what they say changed.
    //
    // (2026-12-28) How it lands said "Holds on branch" until it was picked, in a sandbox that lands everything by itself.
    // It says what will happen, and nothing at all until the sandbox has said what that is.
    private fun drawPills() {
        val unconnected = Catalog.unconnected
        val house = seal?.takeIf { opening && it.offered }
        val private = house?.let { picks.private ?: it.startsPrivate }
        val chips = picks.chips(opening, landing = false).filter { it != Control.PLACEMENT }.map { control -> control to menus.value(control) }
        val lands = if (opening && menus.landing != null) menus.value(Control.LAND) else null
        val shown = listOf(chips, private, lands, unconnected)
        if (chipsShown == shown) return
        chipsShown = shown
        labels.removeAllViews()
        // With no model there is nothing to choose for the agent yet: the one press is the way to get one.
        if (unconnected) {
            val connect = words(R.string.chat_words_connect_a_model)
            labels.addView(pill(R.drawable.glyph_key, connect, connect, R.color.link) { menus.connect() })
            return
        }
        if (house != null && private != null) {
            val said = words(if (private) R.string.chat_seal_private else R.string.chat_seal_shared)
            labels.addView(pill(if (private) R.drawable.ic_lock else R.drawable.ic_unlock, said, "${words(R.string.chat_seal_who)}: $said") { menus.seal(house.startsPrivate) })
        }
        if (lands != null) {
            labels.addView(pill(if (menus.lands) R.drawable.ic_land else R.drawable.ic_branch, lands, "${menus.title(Control.LAND)}: $lands") { menus.land() })
        }
        chips.forEach { (control, value) ->
            labels.addView(pill(menus.icon(control), value, "${menus.title(control)}: $value") { menus.open(control) })
        }
    }

    // One pill: its glyph at 13dp, 5 before its words at 12.1 in the muted ink, 10 in from the sides; 6 between pills.
    private fun pill(glyph: Int, said: String, label: String, ink: Int = R.color.muted, onClick: () -> Unit): android.widget.TextView =
        ui.text(said, Ui.Type.META, ink).apply {
            val size = ui.dp(PILL_GLYPH)
            setCompoundDrawablesRelative(ui.icon(glyph, ink).apply { setBounds(0, 0, size, size) }, null, null, null)
            compoundDrawablePadding = ui.dp(5)
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 1
            minHeight = ui.dp(TARGET)
            setPadding(ui.dp(10), 0, ui.dp(10), 0)
            background = ui.pillFace()
            contentDescription = label
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply { marginEnd = ui.dp(6) }
        }

    // One of the row's presses (the mock's `.cbtn`): its glyph at 20dp in a 42dp square, 13 round, inside the target
    // it [reach]es past it to, named for TalkBack.
    private fun tool(glyph: android.graphics.drawable.Drawable?, label: String, reach: Rect, width: Int = TOOL, onClick: () -> Unit): android.widget.ImageView =
        android.widget.ImageView(activity).apply {
            setImageDrawable(glyph)
            contentDescription = label
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
            val inset = ui.dp((TOOL - GLYPH) / 2)
            val side = ui.dp((width - GLYPH) / 2)
            setPadding(reach.left + side, reach.top + inset, reach.right + side, reach.bottom + inset)
            background = ui.press(null, TOOL_RADIUS, reach)
            layoutParams = LayoutParams(reach.left + ui.dp(width) + reach.right, reach.top + ui.dp(TOOL) + reach.bottom)
            setOnClickListener { onClick() }
        }

    // Which presses the row ends in, from what the box holds and whether a turn runs.
    private fun refreshSend() {
        refreshStanding()
        if (!assistant && !sheet) drawChips()
        val end = RowEnd.of(staged, running = turn == true, keeps = draftable)
        when (end.corner) {
            RowEnd.Press.SEND -> when (val at = goesAt) {
                null -> (if (turn == true) steerFaces.getValue(vocabulary) else sendFace).let { go.show(it, answering ?: it.said) }
                else -> go.show(laterFace, words(R.string.chat_chat_held_send_at, menus.clock(at)))
            }
            else -> go.show(mic)
        }
        beside.show(stopFace, words(vocabulary.stop))
        beside.visibility = if (end.stops) View.VISIBLE else View.GONE
        toolbar.drafts = end.drafts
        refreshMore()
        val held = staged && (waiting || owed != null)
        go.isEnabled = !held
        go.alpha = if (held) 0.6f else 1f
        // TalkBack says what holding Send does, and nothing while it does nothing.
        if (bookable != go.isLongClickable) {
            go.isLongClickable = bookable
            ViewCompat.replaceAccessibilityAction(go, AccessibilityActionCompat.ACTION_LONG_CLICK, words(R.string.chat_send_later_title).takeIf { bookable }, null)
        }
    }

    // What stands in the way is said while it does; a spent allowance only once there are words it keeps. A turn that runs
    // takes them whatever its account has left, and a card's answer is that turn's.
    private fun refreshStanding() {
        val now = standing.takeIf { turn != true && answering == null }
        val spent = now as? SendStanding.Spent
        goesAt = spent?.until?.takeIf { bookable }
        standingLine.show((if (spent != null && goesAt == null) null else now) ?: menus.room.offer)
        main.removeCallbacks(due)
        spent?.let { main.postDelayed(due, (it.until - System.currentTimeMillis()).coerceAtLeast(0) + 1_000) }
    }

    // The box's hint names what a message does now (`composerIntent.ts` placeholderFor): steer the running turn, or
    // ask the model it goes to; with nothing connected, the task without a vendor. A hands-off sandbox and the assistant
    // name no vendor either way.
    private fun refreshHint() {
        val provider = Catalog.provider(menus.current().first)?.label
        val hint = override ?: when {
            assistant -> words(R.string.chat_words_ask_anything)
            // The words of the line it grew out of, which it stands in the place of.
            sheet -> words(vocabulary.newAgentAsk)
            vocabulary.plain -> vocabulary.ask(context, provider = null, turn = turn == true)
            Catalog.unconnected -> words(R.string.chat_composer_intent_unconnected_placeholder)
            opening && picks.auto || provider == null -> words(R.string.chat_words_ask_anything)
            else -> vocabulary.ask(context, provider, turn = turn == true)
        }
        // Setting it lays the box out again even where it says the same, and this is asked on every word an agent writes.
        if (hint != input.hint?.toString()) input.hint = hint
    }

    // ---- Sending.

    // [anyway]: now, whatever is said of the account.
    private fun submit(anyway: Boolean = false) {
        val text = ready { submit(anyway) } ?: return
        ComposerText.slash(text)?.let { slash ->
            LocalCommand.of(slash.name, commands.map { it.name })?.let { return answer(it, slash) }
        }
        send(compose(text, goesAt.takeIf { !anyway }?.let { ComposerMenus.Later(at = it, reopen = true) }))
    }

    // A booking goes now, with when it is to send: the sandbox holds it until then.
    private fun book(later: ComposerMenus.Later) {
        val text = ready { book(later) } ?: return
        send(compose(text, later))
    }

    // The words to send; null when there is nothing to send, or while a staged file is on its way to the workspace: then
    // [again] is the press once more, made by itself when the file is in.
    private fun ready(again: () -> Unit): String? {
        if (waiting) return null
        val text = input.text.toString().trim()
        if (text.isEmpty() && !attachments.any) return null
        // A first message with no model to read it would only start an agent that fails.
        if (sheet && Catalog.unconnected) return null.also { say(words(R.string.chat_model_picker_nothing_connected)) }
        if (attachments.uploading) {
            owed = again
            tell(words(R.string.chat_composer_intent_refusal_uploading))
            refreshSend()
            return null
        }
        if (attachments.failed) return null.also { say(words(R.string.chat_composer_intent_refusal_upload_failed)) }
        return text
    }

    private fun compose(text: String, later: ComposerMenus.Later? = null): Composed {
        val options = picks.options(ComposerText.mentions(text), opening)
        // A first message runs at the tier its rungs light, as the web's sends its starting one, not the model's own default.
        val effort = options.effort ?: menus.effortInForce(true).takeIf { opening && !options.auto }
        val sent = picks.knobs(options, menus.runs, menus.effortInForce(opening)).copy(effort = effort, nextWay = next.asked.takeUnless { startSettled })
        // A time of the reader's own takes the place of the end of the turn a check waits for.
        return Composed(text, attachments.paths, if (later == null) sent else sent.copy(sendAt = later.at?.toDouble(), sendAfter = later.after, sendAfterTurn = false, sendAtReopen = later.reopen))
    }

    // The `/` commands this app answers itself (`slashCommands.ts`); the rest are the agent's, sent as words.
    private fun answer(command: LocalCommand, slash: ComposerText.Slash) {
        if (!offers(command)) return say(words(R.string.chat_slash_commands_unavailable, slash.name))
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
                menus.effort(opening)
            } else {
                setEffort(args)
            }
            LocalCommand.STATUS -> {
                input.text.clear()
                tell(status())
            }
            LocalCommand.CLEAR -> {
                input.text.clear()
                // A new agent: the sheet over the board, or this one's box emptied when it is that sheet.
                if (topics) startTopic() else if (!sheet) activity.startActivity(NewAgent.intent(activity))
            }
            LocalCommand.STOP -> {
                input.text.clear()
                if (turn == true) stop() else tell(words(R.string.chat_slash_commands_nothing_running))
            }
            LocalCommand.USAGE -> {
                input.text.clear()
                UsageSheet(activity, ui).show(menus.current().first)
            }
            LocalCommand.RENAME -> if (args.isEmpty()) say(words(R.string.chat_slash_commands_rename_usage)) else rename(args)
            LocalCommand.COPY -> {
                input.text.clear()
                chat?.lastReply { reply ->
                    if (reply == null) return@lastReply tell(words(R.string.chat_slash_commands_nothing_to_copy))
                    val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText(words(R.string.chat_slash_commands_copied), reply))
                    tell(words(R.string.chat_slash_commands_copied))
                }
            }
            // How full it is and its checklist whole are the web's own readouts.
            LocalCommand.CONTEXT, LocalCommand.TODOS -> {
                input.text.clear()
                chat?.openWhole()
            }
            LocalCommand.CONFIG -> {
                input.text.clear()
                WebActivity.open(activity, WebActivity.onSandbox("/sandbox/agent", AppState.snapshot.open))
            }
        }
    }

    // Whether the chat is kept for good and the reader's to start a new topic in, which `/clear` then does.
    private val topics: Boolean get() = !sheet && session?.topics == true

    private fun startTopic() {
        val here = agent ?: return
        if (turn == true) return say(words(R.string.chat_session_memory_busy))
        Calls.send(Request.NewTopic(RequestNewTopicInner(here))) { outcome ->
            if (outcome is Outcome.Failed) say(outcome.content.message) else tell(words(R.string.chat_session_memory_pending_topic))
        }
    }

    private fun rename(title: String) {
        val named = agent ?: return
        input.text.clear()
        Calls.send(Request.Rename(RequestRenameInner(named, title))) { outcome ->
            if (outcome is Outcome.Failed) say(outcome.content.message) else tell(words(R.string.chat_slash_commands_renamed, title))
        }
    }

    // Which of them this composer has at all: with no picks there is no command that makes one, and what is asked of a
    // conversation is asked only of one with something said in it.
    private fun offers(command: LocalCommand): Boolean = when (command) {
        LocalCommand.HELP, LocalCommand.STOP -> true
        LocalCommand.CONTEXT, LocalCommand.TODOS, LocalCommand.RENAME, LocalCommand.COPY -> !assistant && !opening && chat != null
        LocalCommand.CLEAR -> !assistant || topics
        LocalCommand.CONFIG -> !assistant && SandboxSheet.atLeast(AppState.snapshot.openSandbox?.role, "maintainer")
        else -> !assistant
    }

    private fun setModel(query: String) {
        val needle = query.lowercase()
        val offers = Catalog.providers.filter { it.runnable }.flatMap { offer -> offer.models.map { offer to it } }
        val hit = offers.firstOrNull { (_, model) -> model.id.lowercase() == needle || model.label.lowercase() == needle }
            ?: offers.firstOrNull { (_, model) -> model.id.lowercase().contains(needle) || model.label.lowercase().contains(needle) }
        if (hit == null) return say(words(R.string.chat_slash_commands_no_model_match, query))
        picks.goOn(hit.first, hit.second)
        input.text.clear()
        menus.picked()
        tell(words(R.string.chat_slash_commands_model_set, Catalog.short(hit.second.label)))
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
        picks.tier(hit)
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
            "${words(R.string.chat_words_reasoning_effort)}: ${menus.effortInForce(opening)?.let(menus::effortLabel) ?: menus.defaultEffort()}",
        ).joinToString("\n")
    }

    // ---- The `/` and `@` lists over the box.

    private fun refreshLists() {
        val text = input.text?.toString() ?: return
        val caret = input.selectionStart
        if (caret != input.selectionEnd) return popover.hide()
        ComposerText.slashTyping(text, caret)?.let { return showCommands(it) }
        if (!assistant) ComposerText.mentionAt(text, caret)?.let { return showMentions(it) }
        popover.hide()
    }

    private fun showCommands(word: String, help: Boolean = false) {
        loadCommands()
        val theirs = commands.map { it.name }
        val ours = LocalCommand.matching(word).filter { offers(it) && it.word !in theirs }.map { command ->
            ComposerPopover.Item("/${command.word}${hintOf(command)?.let { " $it" }.orEmpty()}", describe(command), mono = true) { take("/${command.word} ") }
        }
        val agents = commands.filter { it.name.contains(word, ignoreCase = true) }.map { command ->
            ComposerPopover.Item("/${command.name}${command.hint?.let { " $it" }.orEmpty()}", command.description, mono = true) { take("/${command.name} ") }
        }
        val items = ours + agents
        if (items.isEmpty()) return popover.hide()
        popover.show(words(R.string.chat_chat_command_popover_commands), items, if (help) words(R.string.chat_slash_commands_in_this_chat) else null)
    }

    private fun describe(command: LocalCommand): String =
        when (command) {
            LocalCommand.HELP -> R.string.chat_slash_commands_help
            LocalCommand.USAGE -> R.string.chat_slash_commands_usage
            LocalCommand.CONTEXT -> R.string.chat_slash_commands_context
            LocalCommand.TODOS -> R.string.chat_slash_commands_todos
            LocalCommand.RENAME -> R.string.chat_slash_commands_rename
            LocalCommand.COPY -> R.string.chat_slash_commands_copy
            LocalCommand.CONFIG -> R.string.chat_slash_commands_config
            LocalCommand.MODEL -> R.string.chat_slash_commands_model
            LocalCommand.EFFORT -> R.string.chat_slash_commands_effort
            LocalCommand.STATUS -> R.string.chat_slash_commands_status
            LocalCommand.CLEAR -> if (topics) R.string.chat_slash_commands_clear_topic else R.string.chat_slash_commands_clear
            LocalCommand.STOP -> R.string.chat_slash_commands_stop
        }.let { words(it) }

    private fun hintOf(command: LocalCommand): String? =
        when (command) {
            LocalCommand.MODEL -> R.string.chat_slash_commands_hint_model
            LocalCommand.EFFORT -> R.string.chat_slash_commands_hint_effort
            LocalCommand.RENAME -> R.string.chat_slash_commands_hint_rename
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
        val settings = settings(mention).filter { query.isEmpty() || it.label.lowercase().contains(query.lowercase()) }.map { setting ->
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

    private fun settings(mention: ComposerText.Mention): List<Setting> {
        val (provider, model) = menus.current()
        val auto = opening && picks.auto
        return listOfNotNull(
            Setting(menus.title(Control.ROLE), menus.value(Control.ROLE), R.drawable.ic_users) { menus.role() },
            Setting(menus.title(Control.PLACEMENT), menus.value(Control.PLACEMENT), R.drawable.ic_desktop) { menus.placement() }.takeIf { opening },
            Setting(words(R.string.shared_model), if (auto) words(R.string.chat_words_auto_label) else Catalog.label(provider, model) ?: provider, R.drawable.ic_sparkles) { menus.model(opening) },
            Setting(words(R.string.chat_composer_quick_pick_effort), menus.effortInForce(opening)?.let(menus::effortLabel) ?: menus.defaultEffort(), R.drawable.ic_bolt) { menus.effort(opening) }.takeUnless { auto },
            // Nothing but the token itself is nothing to book: a time picked for it would send nothing and say nothing.
            Setting(words(R.string.chat_composer_quick_pick_send_later), words(R.string.chat_composer_quick_pick_now), R.drawable.ic_clock) { menus.later(opening, book = ::book) }
                .takeIf { bookable && (attachments.any || input.text.toString().removeRange(mention.start, input.selectionStart).isNotBlank()) },
            Setting(menus.title(Control.LAND), menus.landsSaid(), R.drawable.ic_land) { menus.land() }.takeIf { opening && menus.landing != null },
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

    // What the box holds: its words, and the files that are in the workspace.
    private fun held() = DraftWords(input.text.toString(), attachments.paths)

    private fun readDraft() {
        val asked = agent
        val before = kept
        Calls.send(Request.Draft(RequestDraftInner(asked))) { outcome ->
            val read = (outcome as? Outcome.Draft)?.content ?: return@send
            if (agent != asked || aside || kept !== before) return@send
            // Words put in the box before its draft was read (shared, or offered by a page) go beside it.
            if (held() == kept) show(read.words, read.refused) else keepDraft()
        }
    }

    private fun keepDraft() {
        val now = held()
        if (aside || now == kept) return
        if (turnedAway != null) say(null)
        turnedAway = null
        tellCore(now)
    }

    private fun tellCore(now: DraftWords, then: () -> Unit = {}) {
        keeping++
        Calls.send(Request.KeepDraft(RequestKeepDraftInner(agent, was = kept, words = now))) {
            keeping--
            then()
            if (keeping == 0) settled.also { settled = null }?.invoke()
        }
        kept = now
    }

    // The unsent words are others now: another device's, or those beside this box's own. Not shown over words typed since
    // the box was last kept: the core is told of those next, and says what comes of both.
    private fun heard(event: Event) {
        val said = (event as? Event.Draft)?.content ?: return
        if (said.agent != agent || said.sandbox != AppState.snapshot.open) return
        if (aside) {
            kept = said.words
            turnedAway = said.refused
        } else if (held() == kept) {
            show(said.words, said.refused)
        }
    }

    // [refused]: they came back, and the line over them says why.
    private fun show(words: DraftWords, refused: String?) {
        if (refused != null || turnedAway != null) say(refused)
        turnedAway = refused
        kept = words
        if (input.text.toString() != words.text) {
            // Another device's words go ahead of this box's own, so the caret keeps its distance from the end.
            val after = input.length() - input.selectionEnd
            input.setText(words.text)
            input.setSelection((input.length() - after).coerceIn(0, input.length()))
        }
        attachments.hold(words.attachments)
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
        val NOTHING = DraftWords("", emptyList())
        const val FIELD = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        /** The row's presses (the mock's `.cbtn`): 42dp squares, 13 round, 2 apart, their glyphs 20dp. */
        const val TOOL = 42
        const val TARGET = 48
        const val TOOL_RADIUS = 13f
        const val TOOL_GAP = 2
        const val SIDE_GAP = 8
        const val DRAFT_SIDE = 10
        /** How soon a press after another is the same double tap, ms: Android's own time for one, and the second tap's own. */
        const val DOUBLE_TAP = 400L
        const val GLYPH = 20
        /** The sheet's model press: 36 wide (the mock's `.cbtn.model`). */
        const val MODEL_SHEET = 36
        /** The sheet's rhythm (the mock's `.sheet.compose` gap), and its row's reach past the sheet's padding. */
        const val SHEET_GAP = 12
        const val SHEET_FLUSH = 6
        /** How far the box grows, in lines, before its words scroll; and where it has little height ([low]). */
        const val LINES = 6
        const val LOW_LINES = 2
        const val PILL_GLYPH = 13
        /** How long the box waits after a keystroke before keeping the draft. */
        const val DRAFT_DELAY = 400L
        const val SEARCH_DELAY = 150L
        /** The fewest characters a file search starts at, as the web's. */
        const val MIN_SEARCH = 2
    }
}
