package dev.intentic.app.usage

import android.content.Context
import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.text.format.DateUtils
import dev.intentic.app.R
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.PlanLimit
import java.text.NumberFormat
import kotlin.math.roundToInt

/** Limits in words, the web's own (`usageStatus.ts`): what is left, never what is used, and when the rest is back. */
class AllowanceWords(private val context: Context) {
    private val locale = context.resources.configuration.locales[0]
    private val percent = NumberFormat.getPercentInstance(locale)
    private val narrow = MeasureFormat.getInstance(locale, MeasureFormat.FormatWidth.NARROW)

    /** A limit's name where there is room for a word: "Weekly", "5h", or the models it is for. */
    fun short(limit: PlanLimit): String = limit.scope ?: period(limit) ?: limit.id

    /** Its name in full: "5-hour session", "Weekly", "Weekly · Opus". */
    fun long(limit: PlanLimit): String {
        val scope = limit.scope
        val seconds = limit.seconds?.toLong()
        val name = if (seconds == FIVE_HOURS) context.getString(R.string.chat_usage_status_five_hour_session) else period(limit)
        return when {
            scope == null -> name ?: limit.id
            seconds == FIVE_HOURS -> context.getString(R.string.chat_usage_status_five_hour_scoped, scope)
            name == null -> scope
            else -> context.getString(R.string.chat_usage_status_period_scoped, name, scope)
        }
    }

    private fun period(limit: PlanLimit): String? {
        val seconds = limit.seconds?.toLong() ?: return null
        return when {
            seconds == WEEK -> context.getString(R.string.chat_usage_status_weekly)
            seconds in MONTH -> context.getString(R.string.chat_usage_status_monthly)
            seconds % DAY == 0L -> narrow.format(Measure(seconds / DAY, MeasureUnit.DAY))
            else -> narrow.format(Measure((seconds / HOUR).coerceAtLeast(1), MeasureUnit.HOUR))
        }
    }

    /** "62%"; "<1%" of what is nearly gone, which is not nothing. */
    fun percent(limit: PlanLimit): String {
        val left = Allowances.left(limit)
        return if (left > 0 && left < 1) "<${percent.format(0.01)}" else percent.format(left.roundToInt() / 100.0)
    }

    /** "62% left". */
    fun left(limit: PlanLimit): String = context.getString(R.string.chat_usage_status_percent_left, percent(limit))

    /** "back Mon 11:00"; null where nobody has said when. */
    fun back(until: Double?): String? =
        until?.takeIf { it != Allowances.NEVER_SAID }?.let { context.getString(R.string.chat_chat_capacity_rail_back_at, moment(it.toLong())) }

    /** When [limit] starts again, or that at this pace it is gone before then; null where nobody has said. */
    fun resets(limit: PlanLimit): String? = limit.resetsAt?.let { context.getString(R.string.chat_chat_capacity_rail_resets, moment(it.toLong())) }

    fun runsOut(limit: PlanLimit): String? = limit.runsOutAt?.takeUnless { limit.spent }?.let { context.getString(R.string.common_usage_ring_runs_out, moment(it.toLong())) }

    /** Why [account] cannot take a turn, in a word or two; null where it can, or its limits say so themselves. */
    fun standing(account: AccountUsage): String? =
        when (account.state) {
            AccountStanding.Ready, AccountStanding.Unknown -> null
            AccountStanding.Spent -> back(account.until) ?: context.getString(R.string.chat_picker_accounts_allowance_used_up)
            AccountStanding.Waiting -> back(account.until) ?: context.getString(R.string.chat_chat_capacity_rail_rate_limited)
            AccountStanding.SignIn -> context.getString(R.string.sandbox_plan_limits_panel_fix_reconnect)
            AccountStanding.Verify -> context.getString(R.string.sandbox_plan_limits_panel_fix_verify)
            AccountStanding.Admin -> context.getString(R.string.sandbox_plan_limits_panel_fix_admin)
            AccountStanding.Plan -> context.getString(R.string.chat_picker_accounts_not_on_plan_note)
        }

    /** What [account] has left, for TalkBack and a row's second line: "Weekly 62% left, 5h 88% left". */
    fun line(account: AccountUsage): String? =
        standing(account) ?: Allowances.lanes(account).takeIf { it.isNotEmpty() }?.joinToString(", ") { "${short(it)} ${left(it)}" }

    /** A time to come: how far off within a day, else its weekday and hour, else its date. */
    fun moment(at: Long, now: Long = System.currentTimeMillis()): String {
        val minutes = ((at - now + MINUTE_MS - 1) / MINUTE_MS).coerceAtLeast(1)
        val hours = minutes / 60
        return when {
            minutes < 60 -> context.getString(R.string.chat_reset_in_minutes, minutes)
            hours < 24 && minutes % 60 == 0L -> context.getString(R.string.chat_reset_in_hours, hours)
            hours < 24 -> context.getString(R.string.chat_reset_in_hours_minutes, hours, minutes % 60)
            hours < 24 * 7 -> DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY or DateUtils.FORMAT_SHOW_TIME)
            else -> DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_NO_YEAR)
        }
    }

    private companion object {
        const val HOUR = 3_600L
        const val DAY = 24 * HOUR
        const val FIVE_HOURS = 5 * HOUR
        const val WEEK = 7 * DAY
        val MONTH = 28 * DAY..31 * DAY
        const val MINUTE_MS = 60_000L
    }
}
