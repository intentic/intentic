package dev.intentic.app.usage

import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.PlanLimit

/**
 * One reset ahead as times to send at, either side of it: [before] an hour ahead of [after], where there is allowance left
 * to spend by then. [limit] is null for a spent allowance whose limits its provider does not publish. [awaited]: it is the
 * one a message sent now would be refused until.
 */
data class Reset(val limit: PlanLimit?, val before: Long?, val after: Long, val awaited: Boolean)

/**
 * When the allowance a message would spend is back (the web's `resetChoices.ts`, `runServing.ts`): pure, and given the clock.
 */
object Resets {
    /** A request the instant an allowance is back can still be refused: a send booked for it goes this much later (`RESET_GRACE_MS`). */
    const val GRACE = 60_000L
    private const val MINUTE = 60_000L
    private const val HOUR = 60 * MINUTE

    /** The sandbox keeps a booking from a minute to thirty days. */
    private val BOOKABLE = MINUTE..30L * 24 * HOUR

    /**
     * When a message to [model] on [account] should go instead of now, while its allowance is spent and somebody said when
     * it is back. Null to send now: a refusal with no end named is only its provider's to say.
     */
    fun awaited(account: AccountUsage, model: ModelChoice?, now: Long): Long? {
        if (!Allowances.serves(account) && account.state != AccountStanding.Spent && account.state != AccountStanding.Waiting) return null
        val back = Allowances.back(account, model)?.takeIf { it != Allowances.NEVER_SAID } ?: return null
        return (back.toLong() + GRACE).takeIf { back > now }
    }

    /** The resets ahead of a message to [model] on [account], soonest first, one to a minute. */
    fun of(account: AccountUsage, model: ModelChoice?, now: Long): List<Reset> {
        val awaited = awaited(account, model, now)
        // Before a reset nobody has spent towards there is as much as after it.
        val named = account.limits
            .filter { limit -> limit.used > 0 && if (model == null) limit.models.isEmpty() else Allowances.meters(limit, model) }
            .mapNotNull { limit -> limit.resetsAt?.let { limit to it.toLong() + GRACE } }
        val unnamed = awaited?.takeIf { at -> named.none { sameMinute(it.second, at) } }?.let { listOf(null to it) }.orEmpty()
        return (named + unnamed)
            .filter { it.second - now in BOOKABLE }
            .distinctBy { it.second / MINUTE }
            .sortedBy { it.second }
            .map { (limit, at) ->
                val before = (at - HOUR).takeIf { limit != null && !limit.spent && it - now in BOOKABLE && (awaited == null || it >= awaited) }
                Reset(limit, before, at, awaited = awaited != null && sameMinute(at, awaited))
            }
    }

    private fun sameMinute(left: Long, right: Long): Boolean = left / MINUTE == right / MINUTE
}
