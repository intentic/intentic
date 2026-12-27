package dev.intentic.app.conversation

import android.content.Context
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The model the reader last picked on one provider: its line, so that a newer release of it is taken up as it comes out. */
@Serializable
data class KeptModel(
    val model: String? = null,
    val family: String? = null,
    /** An older release picked beside the newest: that one is meant, and stays. */
    val exact: Boolean = false,
)

/** What the reader last picked for an agent to run on, and what they last picked on each provider before it. */
@Serializable
data class KeptPick(
    val provider: String? = null,
    val auto: Boolean = false,
    val account: String? = null,
    val effort: String? = null,
    val models: Map<String, KeptModel> = emptyMap(),
) {
    /** This, with [picks] made after it; Auto leaves what was picked before it for when it is picked off. */
    fun with(picks: Picks): KeptPick {
        if (picks.auto) return copy(auto = true)
        val effort = picks.effort ?: effort
        val provider = picks.provider ?: return copy(auto = false, effort = effort)
        val offer = Catalog.provider(provider)
        val choice = offer?.models?.firstOrNull { it.id == picks.model }
        val kept = KeptModel(picks.model, choice?.family, exact = choice?.older == true)
        return KeptPick(provider, auto = false, account = picks.account, effort = effort, models = models + (provider to kept))
    }
}

/**
 * What a new agent runs on before anything is picked for it. (2026-12-27) The phone kept no pick, and fell back to the
 * model its sandbox starts on, which for Claude is the first one Anthropic lists: the newest, whatever it is for. New
 * agents started on Sonnet however often Opus was picked.
 *
 * So, as the web starts one (`turnDefaults.ts`): what was last picked, held to its line rather than to its release.
 * With nothing picked on this phone yet, what the reader's newest agent runs. Only then the sandbox's own.
 */
object StartingModel {
    /**
     * The choices to start on, from [providers]; null leaves the sandbox its own. [here] was last picked in this
     * sandbox and [anywhere] in any, whose account is another sandbox's; [running] are the models the reader's agents
     * run, the newest first. Before the list has been read, what was picked here is taken at its word.
     */
    fun of(providers: List<ModelProvider>, here: KeptPick?, anywhere: KeptPick?, running: List<String>): Picks? {
        if (providers.isEmpty()) return here?.provider?.let { Picks(it, here.models[it]?.model, here.auto, here.effort, here.account) }
        return kept(providers, here)
            ?: kept(providers, anywhere)?.copy(account = null)
            ?: running.firstNotNullOfOrNull { model ->
                val offer = providers.firstOrNull { it.runnable && it.models.any { choice -> choice.id == model } } ?: return@firstNotNullOfOrNull null
                Picks(provider = offer.id, model = newest(offer, offer.models.first { it.id == model }.family)?.id ?: model)
            }
    }

    private fun kept(providers: List<ModelProvider>, pick: KeptPick?): Picks? {
        if (pick == null) return null
        val offer = providers.firstOrNull { it.id == pick.provider && it.runnable }
        // Auto alone was ever picked: it needs no provider of its own.
        if (offer == null) return Picks(auto = true).takeIf { pick.auto }
        val model = model(offer, pick)
        val ladder = model?.efforts?.takeIf { it.isNotEmpty() } ?: offer.ladder.orEmpty()
        return Picks(provider = offer.id, model = model?.id, auto = pick.auto, effort = pick.effort?.takeIf { it in ladder }, account = pick.account)
    }

    /** What [offer] is started on: the reader's last pick on it, at its line's newest release, else the sandbox's own. */
    fun model(offer: ModelProvider, pick: KeptPick?): ModelChoice? {
        val kept = pick?.models?.get(offer.id)
        val same = offer.models.firstOrNull { it.id == kept?.model }
        return same?.takeIf { kept?.exact == true }
            ?: kept?.family?.let { newest(offer, it) }
            ?: same
            ?: offer.models.firstOrNull { it.id == offer.defaultModel }
            ?: offer.models.firstOrNull()
    }

    private fun newest(offer: ModelProvider, family: String): ModelChoice? = offer.models.firstOrNull { it.family == family && !it.older }
}

/** The reader's picks, kept on this phone: for each sandbox, and the last one anywhere for a sandbox with none. */
class PickMemory(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun here(sandbox: String?): KeptPick? = sandbox?.let { read(HERE + it) }

    fun anywhere(): KeptPick? = read(ANYWHERE)

    fun keep(sandbox: String?, picks: Picks) {
        val edit = prefs.edit()
        sandbox?.let { edit.putString(HERE + it, write((here(it) ?: KeptPick()).with(picks))) }
        edit.putString(ANYWHERE, write((anywhere() ?: KeptPick()).with(picks)))
        edit.apply()
    }

    private fun read(key: String): KeptPick? = prefs.getString(key, null)?.let { runCatching { Json.decodeFromString(KeptPick.serializer(), it) }.getOrNull() }

    private fun write(pick: KeptPick) = Json.encodeToString(KeptPick.serializer(), pick)

    private companion object {
        const val PREFS = "picks"
        const val HERE = "in:"
        const val ANYWHERE = "last"
    }
}
