package dev.intentic.app.push

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.board.CardWords
import dev.intentic.app.board.SandboxSheet
import dev.intentic.app.core.BoardCard
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Vocabulary
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.web.PlaceLink

/**
 * Draws this app's notifications (redesign area 7): one per daemon tag, in a group per sandbox under its summary, on
 * the waiting channel (high importance), the assistant's own (high) or the news one (default). A notification is drawn whole from its
 * [Notice] each time, asking (its [Offer]'s buttons), answered (its words for a moment, then gone) or failed (why, and
 * Open), so the receiver needs nothing but what its press carried. Nothing here inflates a View.
 */
class Shade(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)
    private val system: NotificationManager? = context.getSystemService(NotificationManager::class.java)

    /** [notice] with [offer]'s buttons (none yet while its ask is read). */
    fun post(notice: Notice, offer: Offer?) {
        if (offer?.settled == true || InFront.holds(notice)) {
            cancel(notice)
            return
        }
        // Worded as its card would be; its buttons carry those words to what follows a press.
        val shown = offer?.let { worded(notice, it) } ?: notice
        val builder = base(shown, shown.title, shown.body)
        offer?.whole?.let { builder.setStyle(NotificationCompat.BigTextStyle().bigText(it)) }
        offer?.acts?.forEachIndexed { index, act -> builder.addAction(action(shown, act, index)) }
        show(shown, builder.build())
        if (notice.waiting) Settle.posted(notice)
    }

    /**
     * What became of a press: its words for a moment then gone, gone at once, or why not with Open kept. Answered, it
     * says the mark [leave] takes [ANSWERED_MS] later.
     *
     * The moment is the caller's timer, not Android's timeout on the post (`setTimeoutAfter`): Android 12 to 14 leave
     * that timeout running when the notification is cancelled or drawn over (the cancel looks the alarm up by an intent
     * that differs from the one it was set with, fixed in 15), so a new ask from the same agent inside those 2.5 s went
     * with it, and its summary too.
     */
    fun settled(notice: Notice, settled: Settled): Long? {
        when (settled) {
            is Settled.Gone -> cancel(notice)
            is Settled.Answered -> {
                val words = say(settled.words)
                val mark = SystemClock.elapsedRealtimeNanos()
                val builder = base(notice, notice.title, words)
                    .setSilent(true)
                    .setOngoing(false)
                    .addExtras(Bundle().apply { putLong(EXTRA_GOING, mark) })
                show(notice, builder.build(), going = true)
                Settle.gone(notice.key)
                return mark
            }
            is Settled.Refused -> undone(notice, CardWords.refused(context, settled.land), null)
            is Settled.Failed -> undone(notice, say(settled.why), settled.detail)
        }
        return null
    }

    // A press that did not go through: why, with what else is known under it, and the way in to see to it.
    private fun undone(notice: Notice, why: String, detail: String?) {
        val builder = base(notice, notice.title, why)
            .setStyle(NotificationCompat.BigTextStyle().bigText(listOfNotNull(why, detail).joinToString("\n")))
            .setSilent(true)
            .addAction(action(notice, Act(Move.OPEN, Words(R.string.ui_action_open)), 0))
        show(notice, builder.build())
    }

    /** Takes the answered [notice] [settled] marked away, unless something newer was drawn under its tag since. */
    fun leave(notice: Notice, mark: Long) {
        if (active().any { it.id == ID && it.tag == notice.key && it.notification.extras.getLong(EXTRA_GOING) == mark }) cancel(notice)
    }

    /** Takes [notice] away, and its sandbox's summary with the last of them. */
    fun cancel(notice: Notice) = cancel(notice.key, notice.sandbox)

    fun cancel(key: String, sandbox: String) {
        manager.cancel(key, ID)
        Settle.gone(key)
        if (children(sandbox, except = key).isEmpty()) manager.cancel(summaryTag(sandbox), ID)
    }

    /** Takes away the news of [agent] in [sandbox]: its conversation is open, and says it all. */
    fun read(agent: String, sandbox: String) {
        for (shown in children(sandbox, except = null)) {
            val extras = shown.notification.extras
            if (extras.getString(EXTRA_AGENT) == agent && !extras.getBoolean(EXTRA_WAITING)) shown.tag?.let { cancel(it, sandbox) }
        }
    }

    /** Takes away [sandbox]'s summary of what finished: its board is on screen, and says it all. */
    fun caughtUp(sandbox: String) {
        val key = Notice.summaryKey(sandbox)
        if (active().any { it.id == ID && it.tag == key }) cancel(key, sandbox)
    }

    /** Takes away every notification of the account that signed out: its words are not for whoever signs in next. */
    fun clear() {
        for (shown in active()) {
            if (shown.id != ID || shown.notification.group?.startsWith(GROUP) != true) continue
            manager.cancel(shown.tag, ID)
            shown.tag?.let(Settle::gone)
        }
    }

    /** Every notification of ours on screen now that waits on the person: its tag, sandbox, agent and the card it asks. */
    fun waitingOnScreen(): List<Settle.Shown> =
        active().filter { it.notification.extras.getBoolean(EXTRA_ON_CARD) }.mapNotNull { shown ->
            val extras = shown.notification.extras
            val sandbox = extras.getString(EXTRA_SANDBOX) ?: return@mapNotNull null
            Settle.Shown(shown.tag ?: return@mapNotNull null, sandbox, extras.getString(EXTRA_AGENT), extras.getString(EXTRA_ASKED))
        }

    private fun base(notice: Notice, title: String, body: String): NotificationCompat.Builder {
        channels(context)
        val extras = Bundle().apply {
            putString(EXTRA_SANDBOX, notice.sandbox)
            putString(EXTRA_AGENT, notice.agent)
            putString(EXTRA_ASKED, notice.asked)
            putBoolean(EXTRA_WAITING, notice.waiting)
            putBoolean(EXTRA_ON_CARD, notice.waiting && notice.onCard)
        }
        return NotificationCompat.Builder(context, channel(notice))
            .setSmallIcon(R.drawable.glyph_robot)
            .setColor(BRAND)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSubText(sandboxName(notice.sandbox))
            .setGroup(group(notice.sandbox))
            .setAutoCancel(true)
            // Drawn again with its buttons, a notification does not ring again. The assistant's next message replaces the
            // one before it too, and that is somebody speaking again; the summary rings when the daemon says it does.
            .setOnlyAlertOnce(!notice.assistant && !notice.summary)
            .setSilent(notice.silent || notice.quiet)
            .setCategory(
                when {
                    notice.waiting -> NotificationCompat.CATEGORY_REMINDER
                    notice.assistant -> NotificationCompat.CATEGORY_MESSAGE
                    else -> NotificationCompat.CATEGORY_STATUS
                },
            )
            .setPriority(if (notice.waiting || notice.assistant) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(opening(notice, review = false))
            .addExtras(extras)
    }

    @SuppressLint("MissingPermission") // Checked: areNotificationsEnabled is false without POST_NOTIFICATIONS on 13+.
    private fun show(notice: Notice, notification: Notification, going: Boolean = false) {
        if (!manager.areNotificationsEnabled()) return
        try {
            manager.notify(notice.key, ID, notification)
            summarize(notice, going)
        } catch (denied: SecurityException) {
            // POST_NOTIFICATIONS was taken back between the check and the post: nothing to show.
        }
    }

    // The sandbox's summary, posted with each of its notifications: Android bundles a group of two or more under it, and
    // draws a group of one as that one alone. The system's list may not hold a notification posted a moment ago, so the
    // one just drawn is counted by hand. One that is going (answered) is left out of its lines; when [leave] takes it,
    // [cancel] takes the summary too if nothing else is left, as a summary would otherwise outlive its last child alone.
    @SuppressLint("MissingPermission")
    private fun summarize(notice: Notice, going: Boolean) {
        val others = children(notice.sandbox, except = notice.key)
        val name = sandboxName(notice.sandbox)
        val lines = NotificationCompat.InboxStyle().also { style ->
            if (!going) style.addLine(notice.title)
            others.forEach { child -> child.notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.let(style::addLine) }
            name?.let(style::setSummaryText)
        }
        val waiting = notice.waiting || others.any { it.notification.extras.getBoolean(EXTRA_WAITING) }
        val summary = NotificationCompat.Builder(context, if (waiting) WAITING else channel(notice))
            .setSmallIcon(R.drawable.glyph_robot)
            .setColor(BRAND)
            .setContentTitle(name ?: context.getString(R.string.app_name))
            .setStyle(lines)
            .setSubText(name)
            .setGroup(group(notice.sandbox))
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setSilent(true)
            .setContentIntent(opening(notice.copy(url = null), review = false))
        manager.notify(summaryTag(notice.sandbox), ID, summary.build())
    }

    private fun channel(notice: Notice): String =
        when {
            notice.waiting -> WAITING
            notice.assistant -> ASSISTANT
            else -> NEWS
        }

    private fun active() = try {
        system?.activeNotifications.orEmpty().toList()
    } catch (error: RuntimeException) {
        emptyList()
    }

    private fun children(sandbox: String, except: String?) =
        active().filter { shown ->
            shown.notification.group == group(sandbox) &&
                shown.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 &&
                shown.tag != except
        }

    private fun action(notice: Notice, act: Act, index: Int): NotificationCompat.Action {
        val label = say(act.label)
        val code = "${notice.key}#$index".hashCode()
        return when (act.move) {
            Move.OPEN -> NotificationCompat.Action.Builder(0, label, opening(notice, review = false, code = code)).build()
            Move.REVIEW -> NotificationCompat.Action.Builder(0, label, opening(notice, review = true, code = code)).build()
            Move.ANSWER, Move.LAND -> {
                val intent = AnswerReceiver.intent(context, Press(notice, act), settled = act.settled?.let(::say))
                val pending = PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                NotificationCompat.Action.Builder(0, label, pending)
                    .setShowsUserInterface(false)
                    .setAuthenticationRequired(act.guarded)
                    .build()
            }
            Move.REPLY -> {
                // The one mutable intent: Android writes the typed words into it.
                val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val intent = AnswerReceiver.intent(context, Press(notice, act), settled = null)
                val pending = PendingIntent.getBroadcast(context, code, intent, mutable or PendingIntent.FLAG_UPDATE_CURRENT)
                val input = RemoteInput.Builder(AnswerReceiver.REPLY)
                    .setLabel(context.getString(if (act.question != null) R.string.chat_chat_question_card_type_answer else R.string.shell_phone_notifications_reply))
                    .build()
                NotificationCompat.Action.Builder(0, label, pending)
                    .addRemoteInput(input)
                    .setAllowGeneratedReplies(false)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                    .setShowsUserInterface(false)
                    .setAuthenticationRequired(act.guarded)
                    .build()
            }
        }
    }

    /**
     * Where a press goes: a conversation as the web link the app already routes (it opens natively, its changes over it),
     * and anything else as the page of its sandbox it is about, or that sandbox's board ([PlaceLink]).
     */
    private fun opening(notice: Notice, review: Boolean, code: Int = notice.key.hashCode()): PendingIntent {
        val agent = notice.agent
        val link = when {
            agent == null || notice.page != null -> null
            review -> "${BuildConfig.WEB_URL}/agents/${Uri.encode(agent)}?view=changes&sandbox=${Uri.encode(notice.sandbox)}"
            else -> "${BuildConfig.WEB_URL}/agents/${Uri.encode(agent)}?sandbox=${Uri.encode(notice.sandbox)}"
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            if (link != null) data = Uri.parse(link) else PlaceLink(notice.sandbox, notice.page).into(this)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    // Work ready to land says so, in the title or, in plain words, under the conversation's name; any other turn's end is
    // its conversation's: which one, and how it ended.
    private fun worded(notice: Notice, offer: Offer): Notice {
        offer.ready?.let { card -> return notice.copy(title = readyTitle(card, offer.words) ?: notice.title, body = readyBody(card, offer.words)) }
        val card = offer.turn ?: return notice
        val title = card.title ?: return notice
        return notice.copy(title = title, body = CardWords.failure(context, card)?.text ?: context.getString(R.string.shell_desktop_signal_finished))
    }

    private fun readyTitle(card: BoardCard, words: Vocabulary): String? =
        card.title?.let { if (words.plain) it else context.getString(R.string.shell_phone_notifications_ready_to_land, it) }

    // `+64 −12 · 7 files · annual-copy`: what it wrote and where, as the mock's shade and the session's name say it. In
    // plain words "Ready to accept · +64 −12 · 7 files": the title is the conversation's alone, and no branch is spoken of.
    private fun readyBody(card: BoardCard, words: Vocabulary): String {
        val parts = ArrayList<String>()
        if (words.plain) parts.add(context.getString(words.readyToLand))
        val added = card.diffInsertions
        val removed = card.diffDeletions
        if (added != null || removed != null) parts.add("+${added ?: 0u} −${removed ?: 0u}")
        card.diffFiles?.let { files -> parts.add(context.resources.getQuantityString(R.plurals.chat_chat_land_strip_files, files.toInt(), files.toInt())) }
        card.branch?.takeUnless { words.plain }?.let { parts.add(it.removePrefix("agent/")) }
        return parts.joinToString(" · ").ifEmpty { context.getString(words.readyToLand) }
    }

    private fun say(words: Words): String =
        words.text ?: if (words.arg != null) context.getString(words.res, words.arg) else context.getString(words.res)

    private fun sandboxName(sandbox: String): String? = AppState.snapshot.sandboxes.firstOrNull { it.id == sandbox }?.name

    companion object {
        /** Every notification is its tag's: a newer one under the same tag replaces it, as the daemon means it to. */
        const val ID = 0

        /** How long "Answered: Hosted page" stays before it goes by itself. */
        const val ANSWERED_MS = 2_500L

        private const val WAITING = "waiting"
        private const val NEWS = "news"
        private const val ASSISTANT = "assistant"
        private const val EXTRA_SANDBOX = "dev.intentic.app.notify.sandbox"
        private const val EXTRA_AGENT = "dev.intentic.app.notify.agent"
        private const val EXTRA_ASKED = "dev.intentic.app.notify.asked"
        private const val EXTRA_WAITING = "dev.intentic.app.notify.waiting"
        private const val EXTRA_ON_CARD = "dev.intentic.app.notify.card"
        private const val EXTRA_GOING = "dev.intentic.app.notify.going"

        /** The launcher icon's orange, which the mock's shade shows the app's notifications in. */
        internal const val BRAND = 0xFFC25600.toInt()

        private const val GROUP = "sandbox:"

        fun group(sandbox: String) = "$GROUP$sandbox"

        fun summaryTag(sandbox: String) = "summary:$sandbox"

        /** The reader may land work there (the web's `canShip`), as the board's Land now asks. */
        fun canLand(sandbox: String): Boolean =
            SandboxSheet.atLeast(AppState.snapshot.sandboxes.firstOrNull { it.id == sandbox }?.role, "maintainer")

        /**
         * The channels, named and described in the reader's language each time a notification is drawn (Android keeps a
         * channel's importance as first made, and takes a new name or description): what waits on the person, high, so
         * it shows over what they are doing; news, default; and what their assistant says to them, high as a chat's
         * messages are, on its own so its sound can be set apart from the rest.
         */
        fun channels(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            manager.createNotificationChannel(
                NotificationChannel(WAITING, context.getString(R.string.shell_phone_notifications_waiting_channel), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = context.getString(R.string.shell_phone_notifications_waiting_channel_hint)
                },
            )
            manager.createNotificationChannel(
                NotificationChannel(NEWS, context.getString(R.string.shell_phone_notifications_news_channel), NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = context.getString(R.string.shell_phone_notifications_news_channel_hint)
                },
            )
            manager.createNotificationChannel(
                NotificationChannel(ASSISTANT, context.getString(R.string.agents_session_kind_home), NotificationManager.IMPORTANCE_HIGH),
            )
        }
    }
}
