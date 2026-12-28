package dev.intentic.app.board

import android.content.Context
import android.icu.text.ListFormatter
import androidx.annotation.ColorRes
import androidx.annotation.StringRes
import dev.intentic.app.R
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.FailureKind
import dev.intentic.app.core.LandFailed
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.OutcomeLandRefusedInner
import dev.intentic.app.core.Standing
import dev.intentic.app.state.Vocabulary

/** A card's corner pill: its word, and the ink and wash it wears (`agentStatus-chips.ts` tones). */
data class Chip(val text: String, @ColorRes val ink: Int, @ColorRes val wash: Int, val family: Boolean)

/** A card's failure line: what it says, and whether its glyph is a fault (danger) or a decision to make (warning). */
data class FailureLine(val text: String, val danger: Boolean)

/**
 * The words a card says, from the web's catalog by way of the core's verdicts (`BoardCard.standing`,
 * `failure_kind`, `land_failure`): never the daemon's own status word, which "idle" and "awaiting" showed raw before. The
 * sandbox's [Vocabulary] says those about landing.
 */
object CardWords {
    /** The corner's word, or null where the card rests and its glyph speaks instead. */
    fun chip(context: Context, card: BoardCard, words: Vocabulary): Chip? {
        val standing = card.standing ?: return null
        val word = when {
            // At one calling child the word is that child's own; above one the corner counts them (`familyChip`).
            card.familyCalls > 1u -> context.resources.getQuantityString(
                R.plurals.agents_child_rows_need_you,
                card.familyCalls.toInt(),
                card.familyCalls.toInt(),
            )
            else -> word(context, standing, card.failureKind, words)
        }
        val family = card.familyCalls > 0u
        return when (standing) {
            // A spent allowance and a booked send are facts, not faults: the corner's quiet ink.
            Standing.Limit, Standing.Scheduled -> Chip(word, R.color.muted, R.color.overlay, family)
            Standing.New, Standing.Updated -> Chip(word, R.color.link, R.color.primary_tint, family)
            else -> Chip(word, R.color.warning, R.color.warning_tint, family)
        }
    }

    /**
     * Whether the chip is worth drawing on the card itself: not where the card says the same under it, in the ask it
     * carries ([form]) or the sentence it failed on, nor once the reader has [settled] it here. TalkBack hears it always.
     */
    fun chipShown(card: BoardCard, form: AskForm?, settled: Boolean): Boolean {
        if (card.familyCalls > 0u) return true
        if (settled) return false
        return when (form) {
            is AskForm.Choices, is AskForm.Plan, is AskForm.Permission -> false
            is AskForm.Sheet -> form.text.isNullOrBlank()
            is AskForm.Other -> true
            null -> card.standing !in FAILED || card.failure.isNullOrBlank()
        }
    }

    // Endings whose sentence says the word again; a land's needs its chip, which its line goes on from ([failure]).
    private val FAILED = setOf(Standing.Error, Standing.Failure, Standing.Held, Standing.Limit)

    private fun word(context: Context, standing: Standing, kind: FailureKind?, words: Vocabulary): String =
        context.getString(
            when (standing) {
                Standing.Limit -> R.string.agents_agent_status_limit
                Standing.Held -> R.string.agents_agent_status_held
                Standing.ApprovalNeeded -> R.string.agents_agent_status_approval_needed
                Standing.SetupNeeded -> R.string.agents_agent_status_setup_needed
                Standing.NeedsYou, Standing.LeftOpen -> R.string.agents_agent_status_needs_you
                Standing.ReleaseNeeded -> R.string.agents_agent_status_release_needed
                Standing.Question -> R.string.agents_agent_status_question
                Standing.Permission -> R.string.agents_agent_status_permission
                Standing.LandConflict -> R.string.agents_agent_status_land_conflict
                Standing.Edits -> R.string.agents_agent_status_edits
                Standing.CouldntLand -> words.couldntLand
                Standing.NeedsInput -> R.string.agents_agent_status_needs_input
                Standing.Failure -> kind?.let(::kindWord) ?: R.string.agents_agent_status_error
                Standing.Error -> R.string.agents_agent_status_error
                Standing.Interrupted -> R.string.agents_agent_status_interrupted
                Standing.Stopping -> R.string.agents_agent_status_stopping2
                Standing.Stopped -> R.string.agents_agent_status_stopped
                Standing.WaitingOn -> R.string.agents_agent_status_waiting_on
                Standing.Scheduled -> R.string.chat_chat_held_scheduled
                Standing.New -> R.string.agents_words_new
                Standing.Updated -> R.string.agents_agent_status_updated
            },
        )

    // `agentStatus-failure.ts` failureWord.
    @StringRes
    private fun kindWord(kind: FailureKind): Int =
        when (kind) {
            FailureKind.Access -> R.string.agents_agent_status_no_access
            FailureKind.SignedOut -> R.string.agents_agent_status_signed_out
            FailureKind.Key -> R.string.agents_agent_status_key_refused
            FailureKind.Outage -> R.string.agents_agent_status_provider_down
            FailureKind.Model -> R.string.agents_agent_status_model_unavailable
            FailureKind.Settings -> R.string.agents_agent_status_settings_refused
            FailureKind.ContextFull -> R.string.agents_agent_status_context_full
            FailureKind.Update -> R.string.agents_agent_status_update_needed
            FailureKind.Flagged -> R.string.agents_agent_status_flagged
            FailureKind.Limit -> R.string.agents_agent_status_usage_limit
            FailureKind.Privacy -> R.string.agents_agent_status_privacy_hold
            FailureKind.Held -> R.string.agents_agent_status_held
            FailureKind.CutShort -> R.string.agents_agent_status_cut_short
            FailureKind.Command -> R.string.agents_agent_status_unknown_command
            FailureKind.Advisory -> R.string.agents_agent_status_warned
        }

    // The chat's line for each kind (`failureView.ts` KIND_LINES); an advisory has none and says its own words.
    @StringRes
    private fun kindLine(kind: FailureKind): Int? =
        when (kind) {
            FailureKind.Access -> R.string.chat_failure_access
            FailureKind.SignedOut -> R.string.chat_failure_signed_out
            FailureKind.Key -> R.string.chat_failure_key
            FailureKind.Outage -> R.string.chat_failure_outage
            FailureKind.Model -> R.string.chat_failure_model
            FailureKind.Settings -> R.string.chat_failure_settings
            FailureKind.ContextFull -> R.string.chat_failure_context_full
            FailureKind.Update -> R.string.chat_failure_update
            FailureKind.Flagged -> R.string.chat_failure_flagged
            FailureKind.Limit -> R.string.chat_failure_limit
            FailureKind.Privacy -> R.string.chat_failure_privacy
            FailureKind.Held -> R.string.chat_failure_held
            FailureKind.CutShort -> R.string.chat_failure_cut_short
            FailureKind.Command -> R.string.chat_failure_command
            FailureKind.Advisory -> null
        }

    // `agentStatus-attention.ts` landWords; the sandbox's own sentence is said as it came.
    @StringRes
    private fun landLine(why: LandFailed): Int? =
        when (why) {
            LandFailed.LostLink -> R.string.agents_agent_status_lost_link
            LandFailed.ProcessStopped -> R.string.agents_agent_status_land_process_stopped
            LandFailed.TooManyPaths -> R.string.agents_agent_status_land_too_many_paths
            LandFailed.OutputLimit -> R.string.agents_agent_status_land_output_limit
            LandFailed.RepoCorrupt -> R.string.agents_agent_status_land_repo_corrupt
            LandFailed.GitRefused -> R.string.agents_agent_status_git_refused
            LandFailed.Said -> null
        }

    /**
     * The one line a card spends on how its last turn ended (`cardFailure`): a land that broke in the reader's words,
     * else the sandbox's own sentence where it worded it, else this build's line for the failure's kind.
     */
    fun failure(context: Context, card: BoardCard): FailureLine? {
        card.landFailure?.let { why ->
            val land = landLine(why)?.let(context::getString) ?: card.landSaid.orEmpty()
            val said = land.replaceFirstChar { it.titlecase() }
            return FailureLine(if (card.standing == Standing.CouldntLand) said else context.getString(R.string.agents_agent_status_couldnt_land, land), danger = true)
        }
        val said = card.failure?.takeIf { it.isNotBlank() } ?: return null
        val kind = card.failureKind
        val line = if (card.failureOwn || kind == null) said else kindLine(kind)?.let(context::getString)?.removeSuffix(".") ?: said
        return FailureLine(line, danger = kind == null || kind == FailureKind.CutShort)
    }

    /** What a pressed land says when it did not go in (`landPress.ts` landByHand), or null when it did. */
    fun unlanded(context: Context, outcome: Outcome): String? =
        when (outcome) {
            is Outcome.LandRefused -> refused(context, outcome.content)
            is Outcome.Failed -> outcome.content.message
            else -> null
        }

    /** What a refused land says of itself (`refusalWords`): the files that stopped it, and whose they are to clear. */
    fun refused(context: Context, land: OutcomeLandRefusedInner): String {
        val list = ListFormatter.getInstance(context.resources.configuration.locales[0])
        if (land.files.isEmpty()) return context.getString(R.string.agents_agent_actions_land_couldnt_reach, list.format(land.repos))
        val rest = land.more.toInt()
        val more = if (rest > 0) listOf(context.resources.getQuantityString(R.plurals.agents_land_press_more_files, rest, rest)) else emptyList()
        return context.getString(
            if (land.yours) R.string.agents_land_press_yours_in_the_way else R.string.agents_land_press_clashes_on,
            list.format(land.files + more),
        )
    }

    /** The resting glyph's word for TalkBack, read off the daemon's status and what was asked of it (`agentStandingMeta`). */
    fun status(context: Context, card: BoardCard, words: Vocabulary): String =
        context.getString(
            if (card.keptSeparate == true) R.string.agents_agent_status_kept_separate else when (card.status) {
                "working", "starting" -> R.string.shared_running
                "stopping" -> R.string.agents_agent_status_stopping
                "finishing" -> R.string.agents_agent_status_finishing
                "resuming" -> R.string.agents_agent_status_resuming
                "awaiting" -> R.string.shared_needs
                "conflict" -> R.string.agents_agent_status_conflict
                "landed" -> words.landed
                "ready" -> words.readyToLand
                "landing" -> words.landing
                "error", "failed" -> R.string.agents_agent_status_error
                "interrupted" -> R.string.agents_agent_status_interrupted
                "stopped" -> R.string.agents_agent_status_stopped
                else -> R.string.agents_agent_status_idle
            },
        )

    /** The bare session name a branch carries (`agent/<name>`), what Copy session name copies. */
    fun sessionName(branch: String): String = branch.removePrefix("agent/")
}
