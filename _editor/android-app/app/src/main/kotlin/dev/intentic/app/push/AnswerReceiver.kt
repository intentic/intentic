package dev.intentic.app.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.RemoteInput
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.state.Vocabulary
import kotlinx.serialization.json.Json

/**
 * A notification's answer, sent with no activity and no View (redesign area 7): Allow once, Approve, a choice, Land, or
 * Reply's words. The app's start began the core already (IntenticApp); the receiver waits for it to be up, makes one
 * request for the sandbox and agent the notification names, and says on the notification what became of it, all
 * under `goAsync`. "Answered: Hosted page" stays for a moment and goes; an ask someone answered first goes at once; a
 * failure says why and keeps Open. Its log line times the press from arrival to what the notification says.
 */
class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val began = SystemClock.elapsedRealtime()
        val typed = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(REPLY)?.toString()
        val press = read(intent, typed) ?: return
        val shade = Shade(context.applicationContext)
        val pending = goAsync()
        val main = Handler(Looper.getMainLooper())
        val answering = Answering(send = sender, later = { delay, work -> main.postDelayed(work, delay) })
        answering.run(press) run@{ settled ->
            // A settled press's words were made when the notification was drawn: a choice's own, in the reader's language.
            val said = if (settled is Settled.Answered && press.act.move != Move.REPLY) intent.getStringExtra(SETTLED)?.let { Settled.Answered(Words(text = it)) } ?: settled else settled
            val mark = shade.settled(press.notice, said)
            val outcome = when (settled) {
                is Settled.Answered -> "answered"
                is Settled.Failed -> "failed"
                Settled.Gone -> "gone"
            }
            Log.i(TAG, "${press.act.move} $outcome in ${SystemClock.elapsedRealtime() - began} ms")
            if (mark == null) {
                pending.finish()
                return@run
            }
            // "Answered" goes a moment later by this timer (Shade.settled says why not Android's). The broadcast holds
            // the process for it while its ten seconds allow; past them the timer runs in a process Android has not
            // reclaimed yet, and one it has leaves only the answered words behind, which a swipe or the board clears.
            val hold = SystemClock.elapsedRealtime() - began + Shade.ANSWERED_MS < HOLD_MS
            main.postDelayed({
                shade.leave(press.notice, mark)
                if (hold) pending.finish()
            }, Shade.ANSWERED_MS)
            if (!hold) pending.finish()
        }
    }

    companion object {
        /** The RemoteInput key Reply's words come under. */
        const val REPLY = "dev.intentic.app.notify.reply"

        private const val TAG = "IntenticNotify"
        /** How long a press may hold its broadcast, under the ten seconds before Android calls the app unresponsive. */
        private const val HOLD_MS = 9_500L
        private const val TAG_KEY = "tag"
        private const val SANDBOX = "sandbox"
        private const val TITLE = "title"
        private const val BODY = "body"
        private const val URL = "url"
        private const val WAITING = "waiting"
        private const val MOVE = "move"
        private const val ANSWER = "answer"
        private const val QUESTION = "question"
        private const val REQUEST = "request"
        private const val SETTLED = "settled"
        private const val WORDS = "words"

        private val json = Json { classDiscriminator = "type" }

        /**
         * How a press reaches the core: `Calls.send` once it has started, answered on the main thread. A preview build
         * stands in for the sandbox here (`PreviewNotify`); nothing else sets it.
         */
        @Volatile var sender: (Request, (Outcome) -> Unit) -> Unit = { request, answered -> CoreStart.then { Calls.send(request, answered) } }

        /** The broadcast one of [press]'s buttons sends; [settled] is what it says once it went through. */
        fun intent(context: Context, press: Press, settled: String?): Intent =
            Intent(context, AnswerReceiver::class.java).apply {
                // Its own action per press, so Android keeps each button's intent apart from the others'.
                action = "dev.intentic.app.notify.${press.act.move}"
                val notice = press.notice
                putExtra(TAG_KEY, notice.tag)
                putExtra(SANDBOX, notice.sandbox)
                putExtra(TITLE, notice.title)
                putExtra(BODY, notice.body)
                putExtra(URL, notice.url)
                putExtra(WAITING, notice.waiting)
                putExtra(MOVE, press.act.move.name)
                press.act.answer?.let { putExtra(ANSWER, json.encodeToString(CardAnswer.serializer(), it)) }
                putExtra(QUESTION, press.act.question)
                putExtra(REQUEST, press.act.requestId)
                putExtra(SETTLED, settled)
                putExtra(WORDS, press.act.words.name)
            }

        private fun read(intent: Intent, typed: String?): Press? {
            val tag = intent.getStringExtra(TAG_KEY) ?: return null
            val sandbox = intent.getStringExtra(SANDBOX) ?: return null
            val move = intent.getStringExtra(MOVE)?.let { name -> Move.entries.firstOrNull { it.name == name } } ?: return null
            val notice = Notice(
                tag = tag,
                sandbox = sandbox,
                title = intent.getStringExtra(TITLE).orEmpty(),
                body = intent.getStringExtra(BODY).orEmpty(),
                url = intent.getStringExtra(URL),
                waiting = intent.getBooleanExtra(WAITING, false),
                // What it says after a press never rings again.
                silent = true,
            )
            val answer = intent.getStringExtra(ANSWER)?.let { runCatching { json.decodeFromString(CardAnswer.serializer(), it) }.getOrNull() }
            val words = Vocabulary.of(handsOff = intent.getStringExtra(WORDS) == Vocabulary.MAKER.name)
            val act = Act(move, Words(), answer = answer, question = intent.getStringExtra(QUESTION), requestId = intent.getStringExtra(REQUEST), words = words)
            return Press(notice, act, typed)
        }
    }
}
