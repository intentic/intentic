package dev.intentic.app.usage

import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.core.ProviderUsage

/** One provider on the board's strip: the [account] an agent started now would spend, and the limits drawn for it. */
data class Gauge(val provider: ProviderUsage, val account: AccountUsage, val lanes: List<PlanLimit>)

/** How much of a limit is left, as its bar is coloured. */
enum class Level { PLENTY, LOW, EMPTY }

/** What the accounts' limits come to where there is room for a figure or two: pure, so its choices are tested without a screen. */
object Allowances {
    /** How many limits a gauge has room for. */
    const val LANES = 2

    /** What is left of [limit], 0 to 100. */
    fun left(limit: PlanLimit): Double = if (limit.spent) 0.0 else (100.0 - limit.used).coerceIn(0.0, 100.0)

    fun level(limit: PlanLimit): Level =
        when {
            left(limit) >= PLENTY -> Level.PLENTY
            left(limit) >= LOW -> Level.LOW
            else -> Level.EMPTY
        }

    /**
     * The limits [account]'s gauge draws: the ones every model spends, the longest first, as the core lists them; where
     * the plan has only a limit for each family of models, those.
     */
    fun lanes(account: AccountUsage): List<PlanLimit> =
        (account.limits.filter { it.models.isEmpty() }.ifEmpty { account.limits }).take(LANES)

    /**
     * The limit that says how much room [account] has: of the ones every model spends, the first to run dry. Where each
     * family of models has a limit of its own, the family with the most room speaks for the account, since one spent
     * leaves the others running. Null where nothing is measured.
     */
    fun tightest(account: AccountUsage): PlanLimit? {
        val shared = account.limits.filter { it.models.isEmpty() }
        if (shared.isNotEmpty()) return shared.minByOrNull(::left)
        return account.limits.groupBy { it.models }.values.mapNotNull { family -> family.minByOrNull(::left) }.maxByOrNull(::left)
    }

    /** The limit [model]'s own family has on [account], where it leaves less than [tightest] says; else null. */
    fun own(account: AccountUsage, model: ModelChoice): PlanLimit? {
        val family = account.limits.filter { it.models.isNotEmpty() && meters(it, model) }.minByOrNull(::left) ?: return null
        val said = tightest(account) ?: return family
        return family.takeIf { left(it) < left(said) }
    }

    /**
     * The account an agent started on [provider] now would run on: the one it names itself, else the one with the most
     * room, else the one that is back first.
     */
    fun serving(provider: ProviderUsage): AccountUsage? =
        provider.accounts.firstOrNull { it.id == provider.next }
            ?: provider.accounts.filter(::serves).maxByOrNull { account -> tightest(account)?.let(::left) ?: 0.0 }
            ?: provider.accounts.filter { it.state == AccountStanding.Spent || it.state == AccountStanding.Waiting }.minByOrNull { it.until ?: Double.MAX_VALUE }
            ?: provider.accounts.firstOrNull()

    /** Nothing said of [account] keeps it from taking a turn. */
    fun serves(account: AccountUsage): Boolean = account.state == AccountStanding.Ready || account.state == AccountStanding.Unknown

    /** The strip: each provider with something measured, or with no account that can take a turn. */
    fun gauges(providers: List<ProviderUsage>): List<Gauge> =
        providers.mapNotNull { provider ->
            val account = serving(provider) ?: return@mapNotNull null
            Gauge(provider, account, lanes(account)).takeIf { it.lanes.isNotEmpty() || !serves(account) }
        }

    /** Whether [model] spends [limit]: every model does one that names none; else one of its words is in the model's name, whole. */
    fun meters(limit: PlanLimit, model: ModelChoice): Boolean =
        limit.models.isEmpty() || limit.models.any { word -> "${model.id} ${model.label}".hasWord(word) }

    /** When [account] can run [model] again, or [NEVER_SAID]; null where it can now, as far as anyone has said. */
    fun back(account: AccountUsage, model: ModelChoice?): Double? {
        if (!serves(account)) return account.until ?: NEVER_SAID
        val spent = account.limits.filter { it.spent && model != null && meters(it, model) }
        return if (spent.isEmpty()) null else spent.maxOf { it.resetsAt ?: NEVER_SAID }
    }

    /** Out of reach on every one of [accounts]: when the first of them can run [model] again, else null. */
    fun back(accounts: List<AccountUsage>, model: ModelChoice?): Double? {
        if (accounts.isEmpty()) return null
        return accounts.map { back(it, model) ?: return null }.min()
    }

    /** [models] as given, the ones [accounts] can run now ahead of the ones that wait for an allowance, as the web's picker lists them. */
    fun readyFirst(accounts: List<AccountUsage>, models: List<ModelChoice>): List<ModelChoice> = models.sortedBy { back(accounts, it) != null }

    /** A wait nobody has put an end to. */
    const val NEVER_SAID = Double.MAX_VALUE

    private fun String.hasWord(word: String): Boolean {
        var at = indexOf(word, ignoreCase = true)
        while (at >= 0) {
            val end = at + word.length
            if ((at == 0 || !this[at - 1].isLetterOrDigit()) && (end == length || !this[end].isLetterOrDigit())) return true
            at = indexOf(word, at + 1, ignoreCase = true)
        }
        return false
    }

    private const val PLENTY = 35.0
    private const val LOW = 12.0
}
