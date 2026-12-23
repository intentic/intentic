package dev.intentic.app.conversation

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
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
 * What a long press on a row offers, as the web's "Fork here" menu and its reply actions: select or copy the row's
 * text, edit the message, fork (with its files as they were there, or as they are), rewind (pressed twice, as the web's),
 * read a reply aloud, and report a message. On the last turn the only fork is the whole conversation's. Without [forks], where the
 * access has no other conversation to cut one into, it is the rest.
 */
class MessageMenu(private val activity: Activity, private val host: MessageHost, private val speech: Speech, private val forks: Boolean = true) {
    /**
     * [text] the row's words, [select] makes them selectable in place; [actions] is the core's answer for the row
     * (absent while it has none), [live] a turn is running, [isolated] the conversation works in a copy of its own.
     */
    fun show(text: CharSequence, select: () -> Unit, actions: MessageActions?, live: Boolean, isolated: Boolean) {
        val sheet = Sheet(activity, null)
        fun press(action: () -> Unit): (Sheet.Row) -> Unit = {
            sheet.dismiss()
            action()
        }
        sheet.row(R.drawable.ic_msg_select, activity.getString(R.string.sandbox_device_page_select), onClick = press(select))
        sheet.row(R.drawable.ic_msg_copy, activity.getString(R.string.workspace_derived_text_view_copy_text), onClick = press { copy(text) })
        actions?.speech?.let { words ->
            val reading = speech.reading
            sheet.row(R.drawable.ic_msg_speak, activity.getString(if (reading) R.string.chat_read_aloud_stop else R.string.chat_read_aloud_read),
                onClick = press { if (reading) speech.stop() else speech.read(words) })
        }
        if (actions != null) changes(sheet, actions, live, isolated, ::press)
        // Every message, whoever wrote it: Google Play asks for a way to report, in the app, both what an AI wrote and what
        // other people did, and a row does not say which of a shared conversation's people a message is from.
        val words = actions?.let { it.speech ?: text.toString() }
        if (!words.isNullOrBlank()) {
            sheet.row(R.drawable.ic_msg_flag, activity.getString(R.string.chat_message_report_action), onClick = press { report(words) })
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
        val draft = actions.messageText
        if (actions.whole) {
            if (forks) sheet.row(R.drawable.ic_msg_fork, activity.getString(R.string.chat_chat_fork_cut_fork_whole_conversation),
                activity.getString(R.string.chat_chat_fork_cut_new_chat_everything_far), onClick = press { host.fork(actions, ForkFiles.Now, null) })
            return
        }
        if (actions.editable) {
            val why = whyNot(actions, live)
            sheet.row(R.drawable.ic_msg_edit, activity.getString(R.string.chat_words_edit_message),
                why ?: activity.getString(R.string.chat_chat_fork_cut_ask_differently), enabled = why == null, onClick = press { host.edit(actions) })
        }
        // A conversation with a copy of its own forks with its files as they were here, which needs the saved state and
        // a finished turn; its chat alone takes the files as they are. One in the shared tree has only the files now.
        if (forks && isolated) {
            val why = whyNot(actions, live)
            sheet.row(R.drawable.ic_msg_fork, activity.getString(R.string.chat_chat_fork_cut_fork),
                why ?: activity.getString(R.string.chat_chat_fork_cut_new_chat_own_copy), enabled = why == null && !actions.head,
                onClick = press { host.fork(actions, ForkFiles.Then, draft) })
            sheet.row(null, activity.getString(R.string.chat_chat_fork_cut_fork_chat_only), activity.getString(R.string.chat_chat_fork_cut_new_chat_files_they),
                enabled = !actions.head, onClick = press { host.fork(actions, ForkFiles.Now, draft) })
        } else if (forks) {
            sheet.row(R.drawable.ic_msg_fork, activity.getString(R.string.chat_chat_fork_cut_fork), activity.getString(R.string.chat_chat_fork_cut_new_chat_files_they),
                enabled = !actions.head, onClick = press { host.fork(actions, ForkFiles.Now, draft) })
        }
        val why = whyNot(actions, live)
        var armed = false
        sheet.row(R.drawable.ic_msg_rewind, activity.getString(R.string.chat_chat_fork_cut_rewind_chat),
            why ?: activity.getString(R.string.chat_chat_fork_cut_go_back_here), enabled = why == null) { row ->
            // Twice, as the web's: the first press says what it drops.
            if (!armed) {
                armed = true
                val drops = actions.drops.toInt()
                row.hint = activity.resources.getQuantityString(R.plurals.chat_chat_fork_cut_click_again_drops, drops, drops.toString())
                row.title.setTextColor(activity.getColor(R.color.danger))
            } else {
                sheet.dismiss()
                host.rewind(actions)
            }
        }
    }

    // Why going back to this message is not offered now: nothing saved for it, or a turn still running.
    private fun whyNot(actions: MessageActions, live: Boolean): String? =
        when {
            !actions.anchored -> activity.getString(R.string.chat_chat_fork_cut_no_saved_state)
            live -> activity.getString(R.string.chat_chat_fork_cut_wait_for_turn)
            else -> null
        }

    private fun copy(text: CharSequence) {
        val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(activity.getString(R.string.workspace_derived_text_view_copy_text), text.toString()))
        Toast.makeText(activity, R.string.ui_action_copied, Toast.LENGTH_SHORT).show()
    }

    private companion object {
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
 * use, in the phone's language, and shut down with the screen.
 */
class Speech(private val context: Context) {
    private var voice: TextToSpeech? = null
    private var ready = false
    private var waiting: String? = null

    @Volatile var reading = false
        private set

    fun read(text: String) {
        val held = voice
        if (held == null) {
            waiting = text
            voice = TextToSpeech(context) { status ->
                ready = status == TextToSpeech.SUCCESS
                if (!ready) failed() else waiting?.let(::speak)
                waiting = null
            }.apply {
                setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(id: String?) {
                        reading = true
                    }

                    override fun onDone(id: String?) {
                        reading = false
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(id: String?) {
                        reading = false
                    }
                })
            }
            return
        }
        if (ready) speak(text) else waiting = text
    }

    fun stop() {
        voice?.stop()
        reading = false
    }

    fun close() {
        voice?.shutdown()
        voice = null
        reading = false
    }

    private fun speak(text: String) {
        val held = voice ?: return
        held.setLanguage(context.resources.configuration.locales[0])
        // Long replies are cut into what the engine takes at once, queued one after another.
        val most = TextToSpeech.getMaxSpeechInputLength()
        val parts = text.chunked(most)
        parts.forEachIndexed { index, part ->
            val queued = held.speak(part, if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, "reply-$index")
            if (queued == TextToSpeech.ERROR) {
                failed()
                return
            }
        }
    }

    private fun failed() {
        reading = false
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            Toast.makeText(context, R.string.chat_read_aloud_failed, Toast.LENGTH_SHORT).show()
        }
    }
}
