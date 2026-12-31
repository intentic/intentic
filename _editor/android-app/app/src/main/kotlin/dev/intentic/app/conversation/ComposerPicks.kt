package dev.intentic.app.conversation

import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.CheckKind
import dev.intentic.app.core.LoopChoice
import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.core.SendOptions
import dev.intentic.app.core.SessionFacts
import dev.intentic.app.core.StartBranch
import dev.intentic.app.usage.Allowances
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What a message carries beside its words, as the activity hands it to the core: Send, an edit or a fork. */
data class Composed(val text: String, val attachments: List<String>, val options: SendOptions) {
    /** It waits for a time or another agent's land rather than going now. */
    val booked: Boolean get() = options.sendAt != null || options.sendAfter != null
}

/** No choice made: each keeps what the conversation already runs with. */
fun noOptions(): SendOptions = SendOptions(mentions = emptyList(), auto = false, sendAfterTurn = false, sendAtReopen = false)

/** How the open sandbox answers for a conversation that gives no answer of its own: whether its finished work lands by itself. */
data class Landing(val byDefault: Boolean)

/** The controls the composer's row and its More menu share (`composerMore.ts`), in the order both read them. */
enum class Control { PLACEMENT, START, ROLE, LAND }

/**
 * What a conversation's next message goes on while nothing is picked here, by its card: what a person picked for it since
 * its last turn, on any device, over what that turn ran on, as the sandbox lays one over the other (`settingsOf`,
 * profile-settings.ts).
 *
 * (2026-12-28) The app read the model alone off the card: the picker said "Any account" over an agent running on one, and
 * took the first provider that lists the model for the one it ran on.
 */
data class Runs(
    val provider: String? = null,
    val model: String? = null,
    val effort: String? = null,
    /** The account it goes on, by the provider that account is of. */
    val accounts: Map<String, String> = emptyMap(),
    /** The account a person picked at [provider] for its next turn, where its card says so. */
    val named: String? = null,
    /** The model of its last turn, which one under way finishes on. */
    val turn: String? = null,
    /** The loop that runs it, and whether it thinks first and is served faster, once its session has said ([SessionFacts]). */
    val loop: String? = null,
    val thinking: Boolean? = null,
    val fast: Boolean? = null,
) {
    companion object {
        /** What [card] and its session's [facts] say; nothing for a new conversation, or one the board does not hold yet. */
        fun of(card: BoardCard?, facts: SessionFacts? = null): Runs {
            if (card == null) return Runs()
            val picked = card.picked
            val stays = picked == null || picked.provider == card.provider
            val model = picked?.model ?: card.model.takeIf { stays }
            return Runs(
                provider = picked?.provider ?: card.provider,
                model = model,
                effort = picked?.effort ?: card.effort.takeIf { stays && model == card.model },
                accounts = buildMap {
                    card.account?.let { account -> card.provider?.let { put(it, account) } }
                    picked?.account?.let { put(picked.provider, it) }
                },
                named = picked?.account,
                turn = card.model,
                loop = facts?.harness,
                thinking = facts?.thinking,
                fast = facts?.fast,
            )
        }
    }
}

/**
 * A fresh session on the work of the agent [of], as the role that one acts as ([actsAs]): a [check] of it, or null for the
 * reader's own ask. Its turn still going ([afterTurn]), the check starts once that ends.
 */
@Serializable
data class Fresh(val of: String, val check: CheckKind? = null, val afterTurn: Boolean = false, val actsAs: String? = null)

/**
 * The composer's choices for the next message. Unset, each keeps what the conversation runs with: the model, effort and
 * account it runs on ([Runs]), every account it may reach. Those a conversation reads only from the message that opens it
 * (where it runs, whether it is private, where it starts, whether its work lands by itself) ride only that message.
 */
@Serializable
data class Picks(
    var provider: String? = null,
    var model: String? = null,
    /** A new conversation's first message picks its model (Auto). */
    var auto: Boolean = false,
    var effort: String? = null,
    var account: String? = null,
    var runner: String? = null,
    var actsAs: String? = null,
    var private: Boolean? = null,
    /** Whether its finished work lands by itself; null follows the sandbox's own answer ([Landing]). */
    var lands: Boolean? = null,
    var fromBranch: StartBranch? = null,
    var fromCopy: String? = null,
    /** What the session is for where it starts from an agent's copy; of any other agent than [fromCopy], nothing. */
    var fresh: Fresh? = null,
    /** The loop that runs it, one of its provider's ([ModelProvider.loops]). */
    var loop: String? = null,
    /** Whether the model thinks before it answers, and is served faster for a higher price. */
    var thinking: Boolean? = null,
    var fast: Boolean? = null,
) {
    /** These choices are [other]'s now, in the one [Picks] a composer and its sheets share. */
    fun become(other: Picks) {
        provider = other.provider
        model = other.model
        auto = other.auto
        effort = other.effort
        account = other.account
        runner = other.runner
        actsAs = other.actsAs
        private = other.private
        lands = other.lands
        fromBranch = other.fromBranch
        fromCopy = other.fromCopy
        fresh = other.fresh
        loop = other.loop
        thinking = other.thinking
        fast = other.fast
    }

    /** These go on [offer] and its model [choice] now. What was picked for another provider is not carried over: whose account pays, and its loop. */
    fun goOn(offer: ModelProvider, choice: ModelChoice?) {
        auto = false
        if (provider != offer.id) {
            account = null
            loop = null
        }
        provider = offer.id
        model = choice?.id
        val ladder = choice?.efforts?.takeIf { it.isNotEmpty() } ?: offer.ladder.orEmpty()
        if (effort != null && effort !in ladder) effort = null
    }

    /**
     * What the next new conversation starts with, this one's first message sent: the model, its effort, loop and thinking,
     * which the web remembers too. Fast speed costs more, so it is asked for each time. Which account pays, where it runs and starts, who it acts as, who reads it and how its work lands were
     * said of the one that was sent, and are at their defaults again.
     */
    fun next(): Picks = Picks(provider = provider, model = model, auto = auto, effort = effort, loop = loop, thinking = thinking)

    /** Whether the work lands by itself in a sandbox that answers [landing]: the reader's own answer, else the sandbox's. */
    fun landsIn(landing: Landing): Boolean = lands ?: landing.byDefault

    /**
     * The reader's answer to whether the work lands by itself. The sandbox's own is no answer of the conversation's, which
     * then follows the sandbox (`composerLanding.ts`); a [fork] always says which, for one that says nothing takes the
     * hold on what it was cut from.
     *
     * (2026-12-28) "Off" cleared the answer whatever the sandbox's was, so in one that lands by itself the work a person
     * held landed all the same.
     */
    fun land(on: Boolean, landing: Landing, fork: Boolean) {
        lands = on.takeIf { fork || it != landing.byDefault }
    }

    /** The provider and model the next message goes on: those picked, else what the conversation [runs] on, else the default. */
    fun goesOn(runs: Runs): Pair<String, String?> {
        val on = provider ?: runs.provider ?: Catalog.providerOf(model ?: runs.model)?.id ?: Catalog.starting()
        // A provider picked with no model of its own starts on its default, never on the model of the one left behind.
        val named = model ?: runs.model.takeIf { provider == null || provider == runs.provider }
        return on to (named ?: Catalog.provider(on)?.defaultModel)
    }

    /**
     * The account the next message goes on: the one picked, else the one the conversation is on at that provider. Null
     * where it is on none, and the sandbox places it.
     */
    fun paidBy(runs: Runs): String? = account ?: runs.accounts[goesOn(runs).first]

    // How a conversation runs goes with it to another model of its provider, and not past that.
    private fun stays(runs: Runs) = goesOn(runs).first == runs.provider

    /** The loop the next message runs on: the one picked, else the conversation's own, else its provider's (`offeredLoops.ts`). */
    fun loopOn(runs: Runs): LoopChoice? {
        val loops = Catalog.provider(goesOn(runs).first)?.loops.orEmpty()
        val wanted = loop ?: runs.loop.takeIf { stays(runs) }
        return loops.firstOrNull { it.id == wanted } ?: loops.firstOrNull()
    }

    /**
     * Whether the model thinks before it answers; null where that is no choice of it. At the top tier it always does: that
     * and thinking are one choice, made by the one pressed last (`sendableThinking`).
     */
    fun thinks(runs: Runs, tier: String?): Boolean? {
        val (on, model) = goesOn(runs)
        if (Catalog.provider(on)?.models?.firstOrNull { it.id == model }?.thinking != true) return null
        return tier == TOP_TIER || (thinking ?: runs.thinking.takeIf { stays(runs) } ?: true)
    }

    /** Whether it is served faster; null where the model is not, or its loop cannot ask (`fastAllowed`). */
    fun hurries(runs: Runs): Boolean? {
        val (on, model) = goesOn(runs)
        if (Catalog.provider(on)?.models?.firstOrNull { it.id == model }?.fast != true || loopOn(runs)?.fast != true) return null
        return fast ?: runs.fast.takeIf { stays(runs) } ?: false
    }

    /** The reader's answer to whether it thinks first, now at [tier]: off is not the top tier's to give. */
    fun think(on: Boolean, tier: String?) {
        thinking = on
        if (!on && tier == TOP_TIER) effort = BELOW_TOP
    }

    /** The tier picked: the top one thinks, whatever was answered before. */
    fun tier(level: String) {
        effort = level
        if (level == TOP_TIER && thinking == false) thinking = true
    }

    /**
     * [options] with how the next message runs, at [tier], where that is anybody's say: a message that names a provider and
     * no loop would go on that provider's own, and one that leaves out the switches runs with neither.
     */
    fun knobs(options: SendOptions, runs: Runs, tier: String?): SendOptions {
        if (options.auto) return options
        return options.copy(
            harness = loop ?: runs.loop.takeIf { options.provider != null && stays(runs) },
            thinking = thinks(runs, tier)?.takeIf { thinking != null || runs.thinking != null },
            fast = hurries(runs)?.takeIf { fast != null || runs.fast != null },
        )
    }

    /**
     * What is picked here of who serves the conversation's next turn, whole, for the sandbox to keep ([Request.Pick]); null
     * with none of it picked, or a conversation it does not hold yet. An account stands in it only where a person named one:
     * a named one is tried even where its allowance reads spent.
     */
    fun told(runs: Runs): SendOptions? {
        if (runs.provider == null || listOf(provider, model, effort, account, loop).all { it == null }) return null
        val (on, model) = goesOn(runs)
        val ladder = Catalog.model(on, model)?.efforts?.takeIf { it.isNotEmpty() } ?: Catalog.provider(on)?.ladder.orEmpty()
        return SendOptions(
            mentions = emptyList(), auto = false, sendAfterTurn = false, sendAtReopen = false,
            provider = on,
            harness = loopOn(runs)?.id ?: loop ?: runs.loop.takeIf { stays(runs) },
            model = model,
            effort = effortInForce(ladder, runs.effort, opening = false),
            account = account ?: runs.named.takeIf { stays(runs) },
        )
    }

    /** The sandbox took them ([told]): they are the conversation's own now, and none of its next message's. */
    fun given() {
        provider = null
        model = null
        effort = null
        account = null
        loop = null
    }

    /** The choices as text, for a screen made again ([read]). */
    fun write(): String = Json.encodeToString(serializer(), this)

    /**
     * The options for a message mentioning [mentions]; [opening] when it is the conversation's first, which also starts
     * it on a private copy of its own, the web's default for a new agent.
     */
    fun options(mentions: List<String>, opening: Boolean): SendOptions {
        val auto = auto && opening
        val copy = fromCopy.takeIf { opening && fromBranch == null }
        val fresh = fresh?.takeIf { it.of == copy }
        return SendOptions(
            mentions = mentions,
            // A first message names the provider the composer shows; the daemon would take Claude for one naming none.
            provider = provider ?: if (opening && !auto) Catalog.starting() else null,
            model = model,
            auto = auto,
            effort = effort.takeUnless { auto },
            account = account.takeUnless { auto },
            actsAs = actsAs,
            isolated = if (opening) true else null,
            runner = runner.takeIf { opening },
            private = private.takeIf { opening },
            lands = lands.takeIf { opening },
            fromBranch = fromBranch.takeIf { opening },
            fromCopy = copy,
            check = fresh?.check,
            sendAfter = copy.takeIf { fresh?.afterTurn == true },
            sendAfterTurn = fresh?.afterTurn == true,
            sendAtReopen = false,
        )
    }

    /**
     * The tier of [ladder] the next message runs at: the one picked, else what the conversation's last turn ran at
     * ([running]), else for its first message ([opening]) the web's starting tier, each clamped to the ladder as the web
     * clamps a pick (`clampEffort`). Null where the model takes no effort, or a conversation that named none.
     */
    fun effortInForce(ladder: List<String>, running: String?, opening: Boolean): String? =
        ladder.getOrNull(ComposerRungs.rung(ladder, effort ?: running ?: STARTING_EFFORT.takeIf { opening }))

    /**
     * Whether [control] exists for this conversation at all; [opening] while nothing has been sent, [landing] while how its
     * work lands is known and the reader's to say.
     */
    fun offered(control: Control, opening: Boolean, landing: Boolean): Boolean =
        when (control) {
            Control.ROLE -> true
            // Read only from the message that opens it: afterwards there is nothing to choose.
            Control.PLACEMENT, Control.START -> opening
            Control.LAND -> opening && landing
        }

    /** Whether [control] is set to something other than its default, which moves it from More onto the row. */
    fun set(control: Control): Boolean =
        when (control) {
            Control.PLACEMENT -> runner != null
            Control.START -> fromBranch != null || fromCopy != null
            Control.ROLE -> actsAs != null
            Control.LAND -> lands != null
        }

    /** The controls on the row as chips: offered, and set. */
    fun chips(opening: Boolean, landing: Boolean): List<Control> = Control.entries.filter { offered(it, opening, landing) && set(it) }

    /**
     * The controls waiting in More: offered, at their default. To a reader of [plain] words only whether its work stays out
     * of the files; one of the others set all the same (an "@" pick) still rides the row.
     */
    fun overflow(opening: Boolean, landing: Boolean, plain: Boolean): List<Control> =
        Control.entries.filter { offered(it, opening, landing) && !set(it) && (!plain || it in PLAIN_OFFERS) }

    companion object {
        /** What [write] kept, or no choice at all when this build cannot read it. */
        fun read(kept: String?): Picks = kept?.let { runCatching { Json.decodeFromString(serializer(), it) }.getOrNull() } ?: Picks()

        /** What More offers in a hands-off sandbox; who reads the conversation is on the row already. */
        private val PLAIN_OFFERS = setOf(Control.LAND)

        /** The tier a new conversation runs at until one is picked: the web's (`DEFAULT_EFFORT`, pickerRunSettings.ts). */
        const val STARTING_EFFORT = "xhigh"

        /** The tier that only runs thinking, and the one switching that off leaves (`effortWithoutThinking`). */
        private const val TOP_TIER = "max"
        private const val BELOW_TOP = "high"

        /** The built-in role that reaches none of the signed-in accounts. */
        const val NO_ACCOUNTS = "no-accounts"

        /** The built-in role every account is reached through: picking it sends no role at all, as the web's does. */
        const val ALL_ACCOUNTS = "full-access"
    }
}

/** The [account] a message runs on, [placed] there by the sandbox rather than by anybody's pick. */
data class Serving(val account: String, val placed: Boolean) {
    companion object {
        /**
         * Whether the sandbox spreads its requests to [offer] over the accounts it holds, each request on its own: a message
         * is then on none of them, and there is none to choose. No account is listed as the provider's own there (the
         * web's `routedRows`).
         */
        fun balanced(offer: ModelProvider): Boolean = offer.accounts.isEmpty()

        /**
         * The account a message to [offer] runs on, as the web's picker marks it (`runServing.ts`): the one it is [paidBy],
         * whatever that has left, else the one the sandbox [said] it would place it on. Until it has said, what it last
         * said of its accounts ([usage]) stands in.
         */
        fun of(offer: ModelProvider, paidBy: String?, said: String?, usage: ProviderUsage?): Serving? {
            if (balanced(offer)) return null
            if (paidBy != null) return Serving(paidBy, placed = false)
            val account = said ?: usage?.let(Allowances::serving)?.id ?: offer.accounts.firstOrNull { !it.needsSignIn }?.id
            return account?.let { Serving(it, placed = true) }
        }
    }
}

/** The model picker's list as last read, for labels: which provider serves a model, and what it is called. */
object Catalog {
    @Volatile var providers: List<ModelProvider> = emptyList()

    fun provider(id: String?): ModelProvider? = providers.firstOrNull { it.id == id }

    /**
     * The provider a new conversation starts on with none picked: Claude while it can run here, else the first that can, as
     * the web falls back (`firstReadyProvider`, access.ts). A model this sandbox runs itself and an installed agent run only
     * when picked. Claude too before the list has been read, and with nothing to run on.
     */
    fun starting(): String =
        DEFAULT_PROVIDER.takeIf { provider(it)?.runnable == true }
            ?: providers.firstOrNull { it.runnable && it.mark !in ONLY_PICKED }?.id
            ?: DEFAULT_PROVIDER

    /** The list has been read, and nothing on it can run: a model is to be connected first. */
    val unconnected: Boolean get() = providers.isNotEmpty() && providers.none { it.runnable }

    /** Whether a provider that can run here is known: until one is, a read that failed or came too early is owed again. */
    fun runs(): Boolean = providers.any { it.runnable }

    /** What a message names when nothing else is picked: the core sends it on Claude, as the daemon does. */
    private const val DEFAULT_PROVIDER = "claude"

    /** The marks (`ModelProvider.mark`) of a local model and of an installed agent. */
    private val ONLY_PICKED = setOf("cpu", "sparkles")

    /**
     * The providers a picker has a page for, each with a model to run: a vendor's API key beside its own sign-in is one
     * more way to pay for the same models, and has none ([keys]).
     */
    fun pages(): List<ModelProvider> = providers.filter { it.runnable && it.beside.let { beside -> beside == null || provider(beside)?.runnable != true } }

    /** The page [provider]'s models are on: its own, or that of the sign-in it is the API key of. */
    fun page(provider: String?): ModelProvider? = pages().let { all ->
        all.firstOrNull { it.id == provider } ?: provider(provider)?.beside?.let { beside -> all.firstOrNull { it.id == beside } }
    }

    /** The API keys that pay for the models of [page] too. */
    fun keys(page: ModelProvider): List<ModelProvider> = providers.filter { it.runnable && it.beside == page.id && it.id != page.id }

    /** [choice] in [offer]'s own list, which may name it otherwise: the same release of the same line. */
    fun twin(offer: ModelProvider, choice: ModelChoice): ModelChoice? =
        offer.models.firstOrNull { it.id == choice.id } ?: offer.models.firstOrNull { it.family == choice.family && it.version == choice.version }

    /** The provider that lists [model], [preferred] first, since one id can be offered by two. */
    fun providerOf(model: String?, preferred: String? = null): ModelProvider? =
        model?.let { id -> provider(preferred)?.takeIf { p -> p.models.any { it.id == id } } ?: providers.firstOrNull { p -> p.models.any { it.id == id } } }

    fun model(provider: String?, model: String?): ModelChoice? =
        model?.let { id -> (providerOf(id, provider))?.models?.firstOrNull { it.id == id } }

    /**
     * The model of [offer] whose id [words] are, which its list does not have (the web's `customEntryFor`): nothing is known
     * of it but its name. Only words joined by hyphens are an id; plain ones are a search.
     */
    fun typed(offer: ModelProvider, words: String): ModelChoice? =
        words.takeIf { MODEL_ID.matches(it) && offer.models.none { known -> known.id == it } }
            ?.let { ModelChoice(id = it, label = it, family = it, version = "", older = false, reasoning = false, fast = false, efforts = emptyList(), thinking = false) }

    private val MODEL_ID = Regex("[\\w.]+(-[\\w.]+)+")

    /** What a model is called on screen: its catalog label in its short form, else its id. */
    fun label(provider: String?, model: String?): String? = model?.let { model(provider, it)?.label?.let(::short) ?: it }

    /**
     * A model's label without its maker's word, where a name of its own follows ("Claude Opus 5.6" is "Opus 5.6", "Kimi K3.1
     * Pro" is "K3.1 Pro") and not a version or a word any maker uses: the web's `shortModelLabel` (`model-label.ts`).
     */
    fun short(label: String): String = MAKER_BEFORE_NAME.replaceFirst(label, "")

    private val MAKER_BEFORE_NAME = Regex(
        "^(?:Claude|Gemini|GLM|GPT|Grok|Kimi|KIMI|Muse)[ -]" +
            "(?!(?:Pro|Max|Ultra|Heavy|Plus|Flash|Mini|Lite|Nano|Fast|Small|Medium|Large" +
            "|Agent|Build|Code|Coder|Codex|Instant|Latest|Live|Preview|Reasoning|Thinking" +
            "|Audio|Embedding|Image|Realtime|Voice)\\b)(?=[A-Z][a-z\\d])",
    )
}
