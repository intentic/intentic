package dev.intentic.app.conversation

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.text.format.DateUtils
import android.widget.Toast
import dev.intentic.app.R
import dev.intentic.app.core.ForkFiles
import dev.intentic.app.core.MessageActions
import dev.intentic.app.core.ReportReason
import dev.intentic.app.ui.Ui

/** What the message menu's presses do on the screen. */
interface MessageHost {
    /** Puts the message's words in the composer; the next send replaces it and everything below. */
    fun edit(actions: MessageActions)

    /** A new chat cut from this one at the message: [files] then (its own copy as it was there) or now. */
    fun fork(actions: MessageActions, files: ForkFiles, draft: String?)

    /** Goes back to the message, dropping it and everything below. */
    fun rewind(actions: MessageActions)

    /** Sends a message to the people who run intentic. */
    fun report(text: String, reason: ReportReason)
}

/**
 * What a long press on a row offers, under when the message was sent: copy it as it was written, select some of it in
 * place, share it, have a reply read aloud; then what changes the conversation, as the web's "Fork here" menu: edit the
 * message, fork, rewind (pressed twice), open a fork cut there before; and report it. A row that can never work here is left out, one that waits for
 * the turn says so. On the last turn the only fork is the whole conversation's; without [forks], where the access has
 * no other conversation to cut one into, there is none.
 */
class MessageMenu(private val activity: Activity, private val host: MessageHost, private val speech: Speech, private val forks: Boolean = true) {
    /**
     * [drawn] the row's words as the list draws them, [select] makes them selectable in place; [actions] is the core's
     * answer for the row (absent while it has none), [live] a turn is running, [isolated] the conversation works in a
     * copy of its own.
     */
    fun show(drawn: CharSequence, select: () -> Unit, actions: MessageActions?, live: Boolean, isolated: Boolean) {
        val sheet = Sheet(activity, null)
        fun press(action: () -> Unit): (Sheet.Row) -> Unit = {
            sheet.dismiss()
            action()
        }
        // The row shows a clock at most: the day it was is said here.
        actions?.at?.let { sheet.section(DateUtils.formatDateTime(activity, it.toLong(), WHEN)) }
        // The message itself, not the line of steps, files and clock drawn round it; a card or a notice is what it draws.
        val words = actions?.words ?: RowView.spoken(drawn, 0, drawn.length)
        if (words.isNotEmpty()) {
            sheet.row(R.drawable.ic_msg_copy, activity.getString(R.string.workspace_derived_text_view_copy_text), onClick = press { copy(words) })
            sheet.row(R.drawable.ic_msg_select, activity.getString(R.string.chat_message_menu_select_text), onClick = press(select))
            sheet.row(R.drawable.ic_msg_share, activity.getString(R.string.workspace_results_share), onClick = press { share(words) })
        }
        actions?.speech?.let { said ->
            val reading = speech.reading
            sheet.row(R.drawable.ic_msg_speak, activity.getString(if (reading) R.string.chat_read_aloud_stop else R.string.chat_read_aloud_read),
                onClick = press { if (reading) speech.stop() else speech.read(said) })
        }
        if (actions != null) changes(sheet, actions, live, isolated, ::press)
        // Every message, whoever wrote it: Google Play asks for a way to report, in the app, both what an AI wrote and what
        // other people did, and a row does not say which of a shared conversation's people a message is from.
        if (actions != null && words.isNotEmpty()) {
            sheet.divider()
            sheet.row(R.drawable.ic_msg_flag, activity.getString(R.string.chat_message_report_action), onClick = press { report(actions.speech ?: words) })
        }
        sheet.show()
    }

    private fun report(text: String) {
        val sheet = Sheet(activity, activity.getString(R.string.chat_message_report_title))
        val ui = sheet.ui
        sheet.add(ui.text(activity.getString(R.string.chat_message_report_sends), Ui.Type.META, R.color.subtle).apply {
            setPadding(ui.dp(20), 0, ui.dp(20), ui.dp(8))
        })
        for ((reason, label) in REASONS) {
            sheet.row(null, activity.getString(label), inset = false) {
                sheet.dismiss()
                host.report(text, reason)
            }
        }
        sheet.show()
    }

    private fun changes(sheet: Sheet, actions: MessageActions, live: Boolean, isolated: Boolean, press: (() -> Unit) -> (Sheet.Row) -> Unit) {
        val offersFork = forks && (actions.whole || !actions.head)
        // Going back needs the state saved with the message: without one, neither press could ever work.
        val back = actions.anchored && !actions.whole
        if (offersFork || back) sheet.divider()
        val wait = if (live) activity.getString(R.string.chat_chat_fork_cut_wait_for_turn) else null
        if (back && actions.editable) {
            sheet.row(R.drawable.ic_msg_edit, activity.getString(R.string.chat_words_edit_message),
                wait ?: activity.getString(R.string.chat_chat_fork_cut_ask_differently), enabled = !live, onClick = press { host.edit(actions) })
        }
        if (offersFork && actions.whole) {
            sheet.row(R.drawable.ic_msg_fork, activity.getString(R.string.chat_chat_fork_cut_fork_whole_conversation),
                activity.getString(R.string.chat_chat_fork_cut_new_chat_everything_far), onClick = press { host.fork(actions, ForkFiles.Now, null) })
        } else if (offersFork) {
            // The files go with it as they were here wherever they can be had: from a conversation with a copy of its own,
            // once its turn is over, which can fork the chat alone too. Otherwise the files as they are now.
            val then = isolated && actions.anchored && !live
            sheet.row(R.drawable.ic_msg_fork, activity.getString(R.string.chat_chat_fork_cut_fork),
                activity.getString(if (then) R.string.chat_chat_fork_cut_new_chat_own_copy else R.string.chat_chat_fork_cut_new_chat_files_they),
                onClick = press { host.fork(actions, if (then) ForkFiles.Then else ForkFiles.Now, actions.messageText) })
            if (then) sheet.row(R.drawable.ic_msg_fork, activity.getString(R.string.chat_chat_fork_cut_fork_chat_only),
                activity.getString(R.string.chat_chat_fork_cut_new_chat_files_they), onClick = press { host.fork(actions, ForkFiles.Now, actions.messageText) })
        }
        if (back) rewind(sheet, actions, live, wait)
        if (!forks || actions.forks.isEmpty()) return
        sheet.divider()
        for (fork in actions.forks) {
            sheet.row(R.drawable.glyph_arrow_up_right, fork.title ?: activity.getString(R.string.chat_chat_fork_cut_untitled_fork),
                activity.getString(R.string.chat_chat_fork_cut_open_fork), onClick = press { activity.startActivity(ConversationActivity.intent(activity, fork.agent)) })
        }
    }

    private fun rewind(sheet: Sheet, actions: MessageActions, live: Boolean, wait: String?) {
        var armed = false
        sheet.row(R.drawable.ic_msg_rewind, activity.getString(R.string.chat_chat_fork_cut_rewind_chat),
            wait ?: activity.getString(R.string.chat_chat_fork_cut_go_back_here), enabled = !live) { row ->
            // Twice, as the web's: the first press says what it drops.
            if (!armed) {
                armed = true
                val drops = actions.drops.toInt()
                row.hint = activity.resources.getQuantityString(R.plurals.chat_message_menu_tap_again_drops, drops, drops.toString())
                row.title.setTextColor(activity.getColor(R.color.danger))
            } else {
                sheet.dismiss()
                host.rewind(actions)
            }
        }
    }

    private fun copy(text: String) {
        val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(activity.getString(R.string.workspace_derived_text_view_copy_text), text))
        // From Android 13 the system says what was copied itself.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) Toast.makeText(activity, R.string.ui_action_copied, Toast.LENGTH_SHORT).show()
    }

    private fun share(text: String) {
        activity.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
    }

    private companion object {
        const val WHEN = DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_ALL
        val REASONS = listOf(
            ReportReason.Offensive to R.string.chat_message_report_offensive,
            ReportReason.Sexual to R.string.chat_message_report_sexual,
            ReportReason.Dangerous to R.string.chat_message_report_dangerous,
            ReportReason.Other to R.string.chat_message_report_other,
        )
    }
}

/**
 * Read aloud, through the phone's own voice (TextToSpeech) where the web asks the sandbox for one: started on first
 * use, in the phone's language, and shut down with the screen. [changed] hears, on the main thread, when it starts and
 * stops, for the strip that ends it.
 */
class Speech(private val context: Context, private val changed: (reading: Boolean) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private var voice: TextToSpeech? = null
    private var ready = false
    private var waiting: String? = null
    // The last piece queued: a long reply is several, and reading ends with it.
    @Volatile private var last: String? = null

    /** From the press to the last word: the voice takes a second to start the first time. Main thread only. */
    var reading = false
        private set(value) {
            if (field == value) return
            field = value
            changed(value)
        }

    fun read(text: String) {
        reading = true
        val held = voice
        if (held == null) {
            waiting = text
            voice = TextToSpeech(context) { status ->
                main.post {
                    ready = status == TextToSpeech.SUCCESS
                    if (!ready) failed() else waiting?.let(::speak)
                    waiting = null
                }
            }.apply {
                setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(id: String?) = Unit

                    override fun onDone(id: String?) = over(id)

                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String?) = over(id)
                })
            }
            return
        }
        if (ready) speak(text) else waiting = text
    }

    fun stop() {
        waiting = null
        last = null
        voice?.stop()
        reading = false
    }

    fun close() {
        voice?.shutdown()
        voice = null
        main.removeCallbacksAndMessages(null)
    }

    // The voice's own thread: a piece ended. One that is not the last is followed by the next, or was cut off by a newer
    // reading.
    private fun over(id: String?) {
        if (id != null && id == last) main.post { if (id == last) reading = false }
    }

    private fun speak(text: String) {
        val held = voice ?: return
        held.setLanguage(context.resources.configuration.locales[0])
        // Long replies are cut into what the engine takes at once, queued one after another.
        val parts = text.chunked(TextToSpeech.getMaxSpeechInputLength())
        val reply = ++replies
        last = "reply-$reply-${parts.lastIndex}"
        parts.forEachIndexed { index, part ->
            val queued = held.speak(part, if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, "reply-$reply-$index")
            if (queued == TextToSpeech.ERROR) {
                failed()
                return
            }
        }
    }

    private var replies = 0

    private fun failed() {
        reading = false
        Toast.makeText(context, R.string.chat_read_aloud_failed, Toast.LENGTH_SHORT).show()
    }
}
