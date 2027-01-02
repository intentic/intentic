import { computed, type ComputedRef } from "vue";
import { type Audience, useAudience } from "../../app/useAudience";
import { t } from "@intentic/ui/i18n";

// The words the shell says for git's mechanisms, one column per audience, read by every surface that says one of them.
// The sandbox's mode picks the column for everyone on it (app/useAudience.ts): plain while hands-off, git's while hands-on.
// A row is the whole label rather than a substitution, so "Land while the agent is working?" and "Accept while the
// assistant is still working?" sit side by side instead of a template guessing at grammar. A word is in the table when a
// maker would have to ask what it means; a word both columns spell the same way is not.

export interface Vocabulary {
    readonly repo: string;
    readonly repos: string;
    // "this repository" as one phrase rather than a noun dropped after "this": other languages pick the pointer word by
    // the noun's gender (Polish "to repozytorium", "ten projekt").
    readonly thisRepo: string;
    readonly agent: string;
    readonly Agent: string;
    readonly branch: string;
    readonly land: string;
    // The land press of a conversation started from a branch: a developer is told the branch, a maker only "Accept".
    readonly landOnto: (branch: string) => string;
    readonly landing: string;
    readonly landAgain: string;
    // What a pressed land says once it is in, by the conversation's name; and one that found nothing left to carry.
    readonly landedInto: (name: string) => string;
    readonly nothingToLand: string;
    // Work a turn on its way lands with nobody pressing (AgentSummary.landsWithNextTurn).
    readonly landsWithNextTurn: string;
    // A conversation's own answer to whether its finished work goes in by itself: the setting's name, its short tag, and
    // its two values. A developer switches landing on; in a hands-off sandbox everything lands, so a maker keeps one out.
    readonly landSetting: string;
    readonly landBadge: string;
    readonly landsItself: string;
    readonly holdsWork: string;
    // A card's standing around the same press: done, waiting for it, and refused.
    readonly landed: string;
    readonly readyToLand: string;
    readonly couldntLand: string;
    readonly landRequested: string;
    readonly requestLand: string;
    readonly requestLandHint: string;
    readonly landWhileWorking: string;
    readonly landWhileWorkingBody: string;
    readonly landAnyway: string;
    readonly discard: string;
    readonly discardHeader: string;
    // The question before the count ("Its 3 changed files"), and the clause after it.
    readonly discardBodyLead: string;
    readonly discardBodyTail: string;
    readonly review: string;
    // The conflict card's one costless press, and the sentence under it.
    readonly resolveConflict: string;
    readonly resolveConflictHint: string;
    // The other half of a refused land: the sentence a card carries for a clash only the user can clear.
    readonly clearYoursHint: string;
    // Putting every file back as a restore point kept it.
    readonly restore: string;
    readonly restoreConfirm: string;
    readonly push: string;
    readonly publish: string;
    readonly sync: string;
    // The same three while one is in flight ("Pushing · 4s"): a word per verb, since English's "-ing" is not how any
    // other language makes one.
    readonly pushing: string;
    readonly publishing: string;
    readonly syncing: string;
    readonly diff: string;
    // The workspace sidebar's second mode, and what its badge says with the count ("3 unsaved changes"): a plural
    // message rather than a noun beside the number, since Polish bends the noun three ways by the count.
    readonly changes: string;
    readonly pendingChanges: (count: number) => string;
    // The file tree's own tile, and the home tile's: the same tile for a developer, two for a maker.
    readonly workspace: string;
    readonly home: string;
    readonly preview: string;
    readonly memoryChip: string;
    readonly memoryTooltip: string;
    readonly referenceChip: string;
    readonly publicChip: string;
    readonly publicTooltip: string;
    // The board and the cards on it: what a developer calls agents and a maker calls threads.
    readonly agents: string;
    readonly newAgent: string;
    readonly searchAgents: string;
    readonly searchAgentsHint: string;
    // What the phone board's line asks before anything is written in it (BoardAsk.vue).
    readonly newAgentAsk: string;
    // What a card or a tab is called before its first message has named it.
    readonly draftTitle: string;
    readonly renameAgent: string;
    readonly archiveAgent: string;
    readonly untitledAgent: string;
    readonly laneActiveEmpty: string;
    readonly laneFinishedEmpty: string;
    readonly laneFinishedFirst: string;
    readonly archiveEmptied: string;
    readonly archiveNothingYet: string;
}

const developer = (): Vocabulary => ({
    repo: t(`views.vocabulary.repository`),
    repos: t(`views.vocabulary.repositories`),
    thisRepo: t(`views.vocabulary.thisRepository`),
    agent: t(`views.vocabulary.agent2`),
    Agent: t(`shared.agent`),
    branch: t(`views.vocabulary.branch`),
    land: t(`agents.words.landNow`),
    landOnto: (branch) => t(`agents.branchStart.commitTo`, { branch }),
    landing: t(`agents.words.landing`),
    landAgain: t(`agents.words.landAgain`),
    landedInto: (name) => t(`agents.useAgentChanges.landed`, { name }),
    nothingToLand: t(`agents.agentActions.nothingLanded`),
    landsWithNextTurn: t(`agents.words.landsWithNextTurn`),
    landSetting: t(`chat.composerQuickPick.landWhenDone`),
    landBadge: t(`chat.composerQuickPick.badgeLand`),
    landsItself: t(`chat.composerQuickPick.landOn`),
    holdsWork: t(`chat.composerQuickPick.landOff`),
    landed: t(`agents.agentStatus.landed`),
    readyToLand: t(`agents.agentStatus.readyToLand`),
    couldntLand: t(`agents.agentStatus.couldntLandChip`),
    landRequested: t(`views.vocabulary.landRequested`),
    requestLand: t(`views.vocabulary.requestLand`),
    requestLandHint: t(`views.vocabulary.landingNeedsMaintainerPuts`),
    landWhileWorking: t(`views.vocabulary.landWhileAgentWorking`),
    landWhileWorkingBody: t(`views.vocabulary.agentStillWritingLanding`),
    landAnyway: t(`views.vocabulary.landAnyway`),
    discard: t(`ui.action.discard`),
    discardHeader: t(`views.vocabulary.discardAgentsWork`),
    discardBodyLead: t(`views.vocabulary.deleteAgentsBranchWorktree`),
    discardBodyTail: t(`views.vocabulary.conversationsIsolatedHistoryGo`),
    review: t(`shared.review`),
    resolveConflict: t(`views.vocabulary.agentResolve`),
    resolveConflictHint: t(`views.vocabulary.mergesInOwnWorktree`),
    clearYoursHint: t(`views.vocabulary.ownUncommittedEditsOn`),
    restore: t(`ui.action.restore`),
    restoreConfirm: t(`views.vocabulary.rewriteAllFilesTo`),
    push: t(`views.vocabulary.push`),
    publish: t(`ui.action.publish`),
    sync: t(`views.vocabulary.sync`),
    pushing: t(`views.vocabulary.pushing`),
    publishing: t(`views.vocabulary.publishing`),
    syncing: t(`views.vocabulary.syncing`),
    diff: t(`views.vocabulary.diff`),
    changes: t(`shared.changes`),
    pendingChanges: (count) => t(`views.vocabulary.uncommittedChangeCount`, { count }, count),
    workspace: t(`shared.workspace`),
    home: t(`shared.workspace`),
    preview: t(`views.vocabulary.appPreview`),
    memoryChip: t(`views.vocabulary.memory`),
    memoryTooltip: t(`views.vocabulary.standingInstructionsReadInto`),
    referenceChip: t(`views.vocabulary.reference`),
    publicChip: t(`views.vocabulary.public`),
    publicTooltip: t(`views.vocabulary.servedOnOpenInternet`),
    agents: t(`shared.agents`),
    newAgent: t(`chat.words.newAgent`),
    searchAgents: t(`agents.words.filterByMessages`),
    searchAgentsHint: t(`agents.agentsView.filterAgentsByMessages`),
    newAgentAsk: t(`chat.words.newAgentAsk`),
    draftTitle: t(`agents.agentStatus.newAgent`),
    renameAgent: t(`agents.agentCard.renameAgent`),
    archiveAgent: t(`agents.agentCard.archiveAgent`),
    untitledAgent: t(`agents.agentStatus.untitledAgent`),
    laneActiveEmpty: t(`agents.agentsView.noAgentsWorkingStart`),
    laneFinishedEmpty: t(`agents.agentsView.finishedAgentsLandWork`),
    laneFinishedFirst: t(`agents.agentsView.finishedFirst`),
    archiveEmptied: t(`agents.agentsView.archiveEmptiedFinishedAgents`),
    archiveNothingYet: t(`agents.agentsView.nothingArchivedYetFinished`),
});

const maker = (): Vocabulary => ({
    repo: t(`views.vocabulary.project`),
    repos: t(`views.vocabulary.projects2`),
    thisRepo: t(`views.vocabulary.thisProject`),
    agent: t(`views.vocabulary.assistant2`),
    Agent: t(`views.vocabulary.assistant`),
    branch: t(`views.vocabulary.draft`),
    land: t(`views.vocabulary.accept`),
    landOnto: () => t(`views.vocabulary.accept`),
    landing: t(`views.vocabulary.accepting`),
    landAgain: t(`views.vocabulary.acceptAgain`),
    landedInto: (name) => t(`views.vocabulary.acceptedInto`, { name }),
    nothingToLand: t(`views.vocabulary.nothingToAccept`),
    landsWithNextTurn: t(`views.vocabulary.acceptsWithNextTurn`),
    landSetting: t(`chat.composerQuickPick.plain.keepSeparate`),
    landBadge: t(`chat.composerQuickPick.plain.badgeSeparate`),
    landsItself: t(`chat.composerQuickPick.plain.goesInItself`),
    holdsWork: t(`agents.agentStatus.keptSeparate`),
    landed: t(`views.vocabulary.accepted`),
    readyToLand: t(`views.vocabulary.readyToAccept`),
    couldntLand: t(`views.vocabulary.couldntAccept`),
    landRequested: t(`views.vocabulary.askedToAccept`),
    requestLand: t(`views.vocabulary.askToAccept`),
    requestLandHint: t(`views.vocabulary.acceptingNeedsMaintainerPuts`),
    landWhileWorking: t(`views.vocabulary.acceptWhileAssistantStill`),
    landWhileWorkingBody: t(`views.vocabulary.assistantStillWritingAccepting`),
    landAnyway: t(`views.vocabulary.acceptAnyway`),
    discard: t(`views.vocabulary.throwAway`),
    discardHeader: t(`views.vocabulary.throwAwayDraft`),
    discardBodyLead: t(`views.vocabulary.throwAwayAssistantsDraft`),
    discardBodyTail: t(`views.vocabulary.go`),
    review: t(`views.vocabulary.look`),
    resolveConflict: t(`views.vocabulary.assistantResolve`),
    resolveConflictHint: t(`views.vocabulary.worksOnOwnCopy`),
    clearYoursHint: t(`views.vocabulary.changesOwnOnFiles`),
    restore: t(`views.vocabulary.goBackTo`),
    restoreConfirm: t(`views.vocabulary.putEveryFileBack`),
    push: t(`views.vocabulary.backUp`),
    publish: t(`views.vocabulary.backUp`),
    sync: t(`views.vocabulary.backUp`),
    pushing: t(`views.vocabulary.backingUp`),
    publishing: t(`views.vocabulary.backingUp`),
    syncing: t(`views.vocabulary.backingUp`),
    diff: t(`views.vocabulary.whatChanged`),
    changes: t(`views.vocabulary.whatChanged`),
    pendingChanges: (count) => t(`views.vocabulary.unsavedChangeCount`, { count }, count),
    workspace: t(`shared.files`),
    home: t(`views.vocabulary.projects`),
    preview: t(`views.vocabulary.appPreview`),
    memoryChip: t(`views.vocabulary.instructions`),
    memoryTooltip: t(`views.vocabulary.standingInstructionsAssistantRead`),
    referenceChip: t(`views.vocabulary.referenceMaterial`),
    publicChip: t(`views.vocabulary.shared`),
    publicTooltip: t(`views.vocabulary.anyoneLinkOpenWhat`),
    agents: t(`views.plain.assistants`),
    newAgent: t(`views.plain.newConversation`),
    searchAgents: t(`views.plain.searchAgents`),
    searchAgentsHint: t(`views.plain.searchAgentsHint`),
    newAgentAsk: t(`chat.composerIntent.plain.placeholderIdle`),
    draftTitle: t(`views.plain.newConversation`),
    renameAgent: t(`views.plain.renameConversation`),
    archiveAgent: t(`views.plain.archiveConversation`),
    untitledAgent: t(`views.plain.untitledConversation`),
    laneActiveEmpty: t(`views.plain.laneActiveEmpty`),
    laneFinishedEmpty: t(`views.plain.laneFinishedEmpty`),
    laneFinishedFirst: t(`views.plain.laneFinishedFirst`),
    archiveEmptied: t(`views.plain.archiveEmptied`),
    archiveNothingYet: t(`views.plain.archiveNothingYet`),
});

const byAudience = (): Record<Audience, Vocabulary> => ({ developer: developer(), maker: maker() });

export const vocabularyFor = (audience: Audience): Vocabulary => byAudience()[audience];

const words: ComputedRef<Vocabulary> = computed(() => vocabularyFor(useAudience().audience.value));

// The sandbox's column, reactive: a surface reads `words.value.land` and repaints when its mode changes.
export const useVocabulary = (): ComputedRef<Vocabulary> => words;
