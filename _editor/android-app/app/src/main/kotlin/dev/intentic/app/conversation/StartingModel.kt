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
    val effort: String? = null,
    val models: Map<String, KeptModel> = emptyMap(),
    /** The loop last picked on each provider, and whether models were to think. */
    val loops: Map<String, String> = emptyMap(),
    val thinking: Boolean? = null,
) {
    /** This, with [picks] made after it; Auto leaves what was picked before it for when it is picked off. */
    fun with(picks: Picks): KeptPick {
        if (picks.auto) return copy(auto = true)
        val effort = picks.effort ?: effort
        val thinking = picks.thinking ?: thinking
        val provider = picks.provider ?: return copy(auto = false, effort = effort, thinking = thinking)
        val offer = Catalog.provider(provider)
        val choice = offer?.models?.firstOrNull { it.id == picks.model }
        val kept = KeptModel(picks.model, choice?.family, exact = choice?.older == true)
        val loops = picks.loop?.let { loops + (provider to it) } ?: loops
        return KeptPick(provider, auto = false, effort = effort, models = models + (provider to kept), loops = loops, thinking = thinking)
    }

    companion object {
        // What an older app kept names an account too, which is no longer kept.
        private val lenient = Json { ignoreUnknownKeys = true }

        /** The pick [write] kept, or null when this build cannot read it. */
        fun read(kept: String?): KeptPick? = kept?.let { runCatching { lenient.decodeFromString(serializer(), it) }.getOrNull() }
    }

    fun write(): String = Json.encodeToString(serializer(), this)
}

/**
 * What a new agent runs on before anything is picked for it. (2026-12-27) The phone kept no pick, and fell back to the
 * model its sandbox starts on, which for Claude is the first one Anthropic lists: the newest, whatever it is for. New
 * agents started on Sonnet however often Opus was picked.
 *
 * So, as the web starts one (`turnDefaults.ts`): what was last picked, held to its line rather than to its release.
 * With nothing picked on this phone yet, what the reader's newest agent runs. Only then the sandbox's own. Never on an
 * account picked for an earlier one: the sandbox places each new agent by what its accounts have left.
 */
object StartingModel {
    /**
     * The choices to start on, from [providers]; null leaves the sandbox its own. [here] was last picked in this
     * sandbox and [anywhere] in any; [running] are the models the reader's agents run, the newest first. Before the list
     * has been read, what was picked here is taken at its word.
     */
    fun of(providers: List<ModelProvider>, here: KeptPick?, anywhere: KeptPick?, running: List<String>): Picks? {
        if (providers.isEmpty()) return here?.provider?.let { Picks(it, here.models[it]?.model, here.auto, here.effort, loop = here.loops[it], thinking = here.thinking) }
        return kept(providers, here)
            ?: kept(providers, anywhere)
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
        val loop = pick.loops[offer.id]?.takeIf { kept -> offer.loops.any { it.id == kept } }
        return Picks(provider = offer.id, model = model?.id, auto = pick.auto, effort = pick.effort?.takeIf { it in ladder }, loop = loop, thinking = pick.thinking)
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
        sandbox?.let { edit.putString(HERE + it, (here(it) ?: KeptPick()).with(picks).write()) }
        edit.putString(ANYWHERE, (anywhere() ?: KeptPick()).with(picks).write())
        edit.apply()
    }

    private fun read(key: String): KeptPick? = KeptPick.read(prefs.getString(key, null))

    private companion object {
        const val PREFS = "picks"
        const val HERE = "in:"
        const val ANYWHERE = "last"
    }
}
