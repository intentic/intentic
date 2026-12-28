package dev.intentic.app.state

import android.content.Context
import androidx.annotation.StringRes
import dev.intentic.app.R

/**
 * What the app calls git's mechanisms and the agents behind them, by the sandbox's mode: plain words while it runs
 * hands-off, git's while it runs hands-on. The web's own table, `_editor/web/src/workbench/views/vocabulary.ts`, of
 * which this holds the rows the app says, by the same names and keys (`scripts/vocabulary.test.mjs` reads both); a view asks
 * it for one of them, never for a catalog key of either column.
 * What the core words itself (the notices and steps of a conversation) it words by the same mode.
 */
enum class Vocabulary(
    @StringRes val agents: Int,
    @StringRes val workspace: Int,
    @StringRes val newAgent: Int,
    /** What the New agent press says before anything is written; hands-on sandboxes ask for a task. */
    @StringRes val newAgentAsk: Int,
    /** What a conversation is called before its first message has named it. */
    @StringRes val untitledAgent: Int,
    @StringRes val laneActiveEmpty: Int,
    @StringRes val land: Int,
    @StringRes val landing: Int,
    @StringRes val landed: Int,
    @StringRes val readyToLand: Int,
    @StringRes val couldntLand: Int,
    @StringRes val landWhileWorking: Int,
    @StringRes val landWhileWorkingBody: Int,
    @StringRes val landAnyway: Int,
    @StringRes val discard: Int,
    @StringRes val discardHeader: Int,
    @StringRes val discardBodyLead: Int,
    @StringRes val discardBodyTail: Int,
    @StringRes val review: Int,
    @StringRes val changes: Int,
    // The rest is not in the web's table: a refused land's press, and the composer's hints and mode row, whose plain words
    // stand beside their git ones (`composerIntent.ts`, `composerMore.ts`).
    @StringRes val retryLand: Int,
    @StringRes val steer: Int,
    @StringRes val askAgain: Int,
    @StringRes val mode: Int,
    @StringRes val modeNote: Int,
) {
    DEVELOPER(
        agents = R.string.shared_agents,
        workspace = R.string.shared_workspace,
        newAgent = R.string.chat_words_new_agent,
        newAgentAsk = R.string.chat_words_new_agent_ask,
        untitledAgent = R.string.agents_agent_status_untitled_agent,
        laneActiveEmpty = R.string.agents_agents_view_no_agents_working_start,
        land = R.string.agents_words_land_now,
        landing = R.string.agents_words_landing,
        landed = R.string.agents_agent_status_landed,
        readyToLand = R.string.agents_agent_status_ready_to_land,
        couldntLand = R.string.agents_agent_status_couldnt_land_chip,
        landWhileWorking = R.string.views_vocabulary_land_while_agent_working,
        landWhileWorkingBody = R.string.views_vocabulary_agent_still_writing_landing,
        landAnyway = R.string.views_vocabulary_land_anyway,
        discard = R.string.ui_action_discard,
        discardHeader = R.string.views_vocabulary_discard_agents_work,
        discardBodyLead = R.string.views_vocabulary_delete_agents_branch_worktree,
        discardBodyTail = R.string.views_vocabulary_conversations_isolated_history_go,
        review = R.string.shared_review,
        changes = R.string.shared_changes,
        retryLand = R.string.agents_agent_session_menu_try_land_again,
        steer = R.string.chat_composer_intent_hint_steer,
        askAgain = R.string.chat_composer_intent_placeholder_edit,
        mode = R.string.chat_words_agent_mode,
        modeNote = R.string.chat_composer_more_how_much_may_do,
    ),
    MAKER(
        agents = R.string.views_plain_assistants,
        workspace = R.string.shared_files,
        newAgent = R.string.views_plain_new_conversation,
        newAgentAsk = R.string.chat_composer_intent_plain_placeholder_idle,
        untitledAgent = R.string.views_plain_untitled_conversation,
        laneActiveEmpty = R.string.views_plain_lane_active_empty,
        land = R.string.views_vocabulary_accept,
        landing = R.string.views_vocabulary_accepting,
        landed = R.string.views_vocabulary_accepted,
        readyToLand = R.string.views_vocabulary_ready_to_accept,
        couldntLand = R.string.views_vocabulary_couldnt_accept,
        landWhileWorking = R.string.views_vocabulary_accept_while_assistant_still,
        landWhileWorkingBody = R.string.views_vocabulary_assistant_still_writing_accepting,
        landAnyway = R.string.views_vocabulary_accept_anyway,
        discard = R.string.views_vocabulary_throw_away,
        discardHeader = R.string.views_vocabulary_throw_away_draft,
        discardBodyLead = R.string.views_vocabulary_throw_away_assistants_draft,
        discardBodyTail = R.string.views_vocabulary_go,
        review = R.string.views_vocabulary_look,
        changes = R.string.views_vocabulary_what_changed,
        retryLand = R.string.views_vocabulary_accept_again,
        steer = R.string.chat_composer_intent_plain_hint_steer,
        askAgain = R.string.chat_composer_intent_plain_placeholder_edit,
        mode = R.string.chat_composer_more_plain_mode,
        modeNote = R.string.chat_composer_more_plain_mode_note,
    ),
    ;

    val plain: Boolean get() = this == MAKER

    /** Why finished work did not go in, in one line: [reason] is the sandbox's own, or a sentence of this app's. */
    fun refused(context: Context, reason: String): String =
        if (plain) "${context.getString(couldntLand)}. ${reason.replaceFirstChar { it.titlecase() }}" else context.getString(R.string.agents_agent_status_couldnt_land, reason)

    /** What the empty box asks for, [turn] while one runs: of the [provider] it goes to, whom plain words leave unnamed. */
    fun ask(context: Context, provider: String?, turn: Boolean): String = when {
        plain -> context.getString(if (turn) R.string.chat_composer_intent_plain_placeholder_steer else R.string.chat_composer_intent_plain_placeholder_idle)
        else -> context.getString(if (turn) R.string.chat_composer_intent_placeholder_steer else R.string.chat_composer_intent_placeholder_idle, provider)
    }

    companion object {
        fun of(handsOff: Boolean): Vocabulary = if (handsOff) MAKER else DEVELOPER
    }
}
