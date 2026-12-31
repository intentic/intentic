package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.widget.LinearLayout
import android.widget.TextView
import dev.intentic.app.R
import dev.intentic.app.board.AgeText
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.StartPlace
import dev.intentic.app.ui.Ui
import dev.intentic.app.usage.Resets

/** What is in the way of a message going now, by what was last read of the account it would spend; null where nothing is. */
sealed interface SendStanding {
    /** Nothing here runs [provider] any more. */
    data class Unconnected(val provider: String) : SendStanding

    /** Its account cannot serve, and only a person can change that, or nobody has said when it will. */
    data class Blocked(val by: AccountStanding) : SendStanding

    /** Its allowance is spent, and back at [until]: a message goes then instead. */
    data class Spent(val until: Long) : SendStanding

    /** This computer is busy and the one called [machine] has room: the agent can start there, or was [moved] there. */
    data class Busy(val machine: String, val moved: Boolean) : SendStanding

    companion object {
        /** For a message to [offer]'s [model] on [account]: what `sendBlockOf` and `spentUntilOf` say of it on the web. */
        fun of(offer: ModelProvider?, account: AccountUsage?, model: ModelChoice?, now: Long): SendStanding? = when {
            offer != null && !offer.runnable -> Unconnected(offer.label)
            account == null -> null
            else -> Resets.awaited(account, model, now)?.let(::Spent) ?: when (account.state) {
                AccountStanding.Ready, AccountStanding.Unknown -> null
                // It was back at the time it gave: what was read of it is old, and a send asks again.
                AccountStanding.Spent, AccountStanding.Waiting -> Blocked(account.state).takeIf { account.until == null }
                else -> Blocked(account.state)
            }
        }
    }
}

/**
 * Where a new agent starts while this computer is busy (the web's `autoPlacement`): [offer]ed there, or put there in [picks]
 * where the sandbox does so by itself, until the reader has said where.
 */
class RoomElsewhere(private val picks: Picks) {
    private var place: StartPlace? = null
    private var moved = false
    private var said = false

    /** The sandbox's last word: one it put elsewhere by itself follows it, back here too. */
    fun heard(now: StartPlace?) {
        if (said) return
        if (moved && picks.runner == place?.runner) picks.runner = null
        place = now
        moved = now != null && now.byItself && picks.runner == null
        if (moved) picks.runner = now?.runner
    }

    /** The reader's own answer, on [runner] or here. */
    fun put(runner: String?) {
        picks.runner = runner
        said = true
    }

    /** What the offer's press does: there, or back here where it was moved. */
    fun press() = put(if (moved) null else place?.runner)

    /** The next agent is asked for itself. */
    fun over() {
        place = null
        moved = false
        said = false
    }

    val offer: SendStanding.Busy?
        get() = place?.takeIf { !said && picks.runner == if (moved) it.runner else null }?.let { SendStanding.Busy(it.name, moved) }
}

/** The line over the box that says a [SendStanding], with the press that answers it. */
@SuppressLint("ViewConstructor")
class StandingLine(private val ui: Ui, private val connect: () -> Unit, private val sendAnyway: () -> Unit, private val place: () -> Unit) : LinearLayout(ui.context) {
    private val ages = AgeText(context)
    private var shown: SendStanding? = null

    init {
        gravity = android.view.Gravity.CENTER_VERTICAL
        minimumHeight = ui.dp(48)
        setPadding(ui.dp(14), 0, ui.dp(4), 0)
        background = ui.surface(R.color.line_subtle, radius = 14)
        visibility = GONE
    }

    fun show(standing: SendStanding?) {
        if (standing == shown) return
        shown = standing
        removeAllViews()
        visibility = if (standing == null) GONE else VISIBLE
        when (standing) {
            null -> Unit
            is SendStanding.Unconnected -> say(words(R.string.chat_chat_account_panel_isnt_connected_in_sandbox, standing.provider), null, words(R.string.chat_words_connect_a_model), connect)
            is SendStanding.Busy ->
                if (standing.moved) say(words(R.string.chat_fleet_advice_moved_plain, standing.machine), null, words(R.string.chat_fleet_advice_keep_here), place, R.drawable.ic_desktop)
                else say(words(R.string.chat_fleet_advice_status_plain), null, words(R.string.chat_fleet_advice_start_there, standing.machine), place, R.drawable.ic_desktop)
            is SendStanding.Spent -> say(
                words(R.string.chat_turn_break_limit_ending),
                words(R.string.chat_send_later_sends_when, ages.clock(standing.until, System.currentTimeMillis())),
                words(R.string.chat_chat_held_send_anyway), sendAnyway, R.drawable.ic_clock,
            )
            is SendStanding.Blocked -> {
                val signIn = standing.by == AccountStanding.SignIn
                val said = when (standing.by) {
                    AccountStanding.SignIn -> R.string.agents_agent_status_signed_out
                    AccountStanding.Verify -> R.string.chat_send_availability_verify_title
                    AccountStanding.Admin -> R.string.chat_send_availability_admin_title
                    AccountStanding.Plan -> R.string.chat_send_availability_plan_title
                    AccountStanding.Spent -> R.string.chat_send_availability_spent_title
                    else -> R.string.chat_send_availability_wait_title
                }
                say(words(said), null, words(if (signIn) R.string.ui_action_reconnect else R.string.shared_models), connect)
            }
        }
    }

    // A [glyph] of its own for what is no trouble; without one it warns.
    private fun say(what: String, then: String?, label: String, press: () -> Unit, glyph: Int? = null) {
        val said = SpannableStringBuilder(what)
        then?.let {
            said.append("  ")
            val from = said.length
            said.append(it)
            said.setSpan(ForegroundColorSpan(ui.color(R.color.muted)), from, said.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val mark = android.widget.ImageView(context).apply {
            setImageDrawable(if (glyph == null) ui.icon(R.drawable.ic_status_warning, R.color.warning) else ui.icon(glyph, R.color.subtle))
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        addView(mark, LayoutParams(ui.dp(16), ui.dp(16)).apply { marginEnd = ui.dp(10) })
        addView(ui.text(said, Ui.Type.ITEM).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        addView(button(label, press))
    }

    private fun button(label: String, press: () -> Unit): TextView =
        ui.button(label, Ui.Tier.QUIET, onClick = press).apply { setPadding(ui.dp(10), 0, ui.dp(10), 0) }

    private fun words(id: Int, vararg args: Any): String = context.getString(id, *args)
}
