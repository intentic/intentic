import { t } from "@intentic/ui/i18n";
import type { SettingEntry } from "../../workbench/hub/hubSearch";
import { GUARDRAIL_GROUPS, groupTitle, useCaseTitle } from "./guardrails/guardrailWords";

// The sandbox hub's cards, as the hub's search and the palette find them (workbench/hub/hubSearch.ts): beside
// sandboxNav.ts, which names the pages, for the same reason that table exists. Each `id` is the `data-setting` mark on
// the card it names, prefixed by its page, and hubSearch.test.ts holds the two to each other, so a card renamed, moved
// or removed here is refused there rather than found by a search that lands on nothing.
//
// A card is listed when it is a setting someone comes looking for. A list (every secret, member, role, area) is its
// page's, found by the page's name and words; a card drawn only in a passing state (a backup to make, an update to take)
// is the page's news, not a place. The page gates what a reader may open (sandboxSections); `shown` repeats a card's own
// `v-if` where it turns on something the search can know (hubSearch.ts HubReader).

/** The words people use for a page that its name does not hold, by slug. */
export const sandboxPageTerms = () =>
    ({
        overview: t(`sandbox.search.pages.overview`),
        copy: t(`sandbox.search.pages.copy`),
        usage: t(`sandbox.search.pages.usage`),
        models: t(`sandbox.search.pages.models`),
        agent: t(`sandbox.search.pages.agent`),
        environment: t(`sandbox.search.pages.environment`),
        secrets: t(`sandbox.search.pages.secrets`),
        extensions: t(`sandbox.search.pages.extensions`),
        access: t(`sandbox.search.pages.access`),
        roles: t(`sandbox.search.pages.roles`),
        contacts: t(`sandbox.search.pages.contacts`),
        map: t(`sandbox.search.pages.map`),
        "data-protection": t(`sandbox.search.pages.dataProtection`),
        "privacy-shield": t(`sandbox.search.pages.privacyShield`),
        guardrails: t(`sandbox.search.pages.guardrails`),
        retention: t(`sandbox.search.pages.retention`),
        activity: t(`sandbox.search.pages.activity`),
        audit: t(`sandbox.search.pages.audit`),
    }) satisfies Readonly<Record<string, string>>;

// The page parts several cards below share: the Agent page's, then the Access page's sign-in.
const INSTRUCTIONS = { slug: `agent`, part: `instructions`, partLabel: () => t(`sandbox.words.instructions`) } as const;
const TOOLS = { slug: `agent`, part: `tools`, partLabel: () => t(`sandbox.sandboxAgent.tools`) } as const;
const FINISHING = { slug: `agent`, part: `finishing`, partLabel: () => t(`sandbox.sandboxAgent.finishing`) } as const;
const WAYS_IN = { slug: `access`, part: `ways-in`, partLabel: () => t(`sandbox.sandboxAccess.partWaysIn`) } as const;

// The words are read by the entries' own functions, when a search asks, since at import time no catalog is registered
// to read them from. In the index's own order: the box, its configuration, who it reaches, then how it handles what
// passes through it.
export const SANDBOX_CARDS: readonly SettingEntry[] = [
    // Overview: what the sandbox is called and looks like (its name and logo), its share of the machine, and its disk. The rest of the page
    // is the sandbox's own report on itself, read rather than set.
    {
        id: `overview-name`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxOverview.sandboxName`),
        terms: () => [
            t(`sandbox.sandboxOverview.renameSandbox`),
            t(`sandbox.sandboxOverview.logoChange`),
            t(`sandbox.search.overviewName`),
        ],
    },
    // How it runs (overview/mode/SandboxModeRow.vue): either mode's name, and the question it answers, find it.
    { id: `overview-mode`, slug: `overview`, title: () => t(`sandbox.mode.howItRuns`), terms: () => [t(`sandbox.search.overviewMode`)] },
    // The second and third answers (overview/answers/): how careful, and what it reaches.
    {
        id: `overview-posture`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxNav.guardrails`),
        terms: () => [t(`sandbox.guardrails.posture.question`), t(`sandbox.search.overviewPosture`)],
    },
    {
        id: `overview-reach`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxOverview.reach`),
        terms: () => [t(`sandbox.search.overviewReach`)],
        shown: (reader) => reader.canShip,
    },
    {
        id: `overview-resources`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxOverview.resources`),
        terms: () => [t(`sandbox.search.overviewResources`)],
    },
    {
        id: `overview-gpu`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxOverview.gpu`),
        terms: () => [t(`sandbox.sandboxOverview.gpuOnRequest`), t(`sandbox.sandboxOverview.gpuAll`)],
    },
    {
        id: `overview-fence`,
        slug: `overview`,
        title: () => t(`sandbox.networkFence.rowLabel`),
    },
    // Drawn only for a sandbox on somebody's own machine (SandboxSleepRow.vue); the reader does not know where it runs,
    // so a hosted sandbox's search finds the page without the row.
    {
        id: `overview-sleep`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxOverview.sleep`),
        terms: () => [t(`sandbox.search.overviewSleep`)],
    },
    // The owner's row, drawn where the platform offers it (overview/domain/SandboxDomainRow.vue), neither of which the search
    // knows, so anyone else finds the page without it.
    {
        id: `overview-domain`,
        slug: `overview`,
        title: () => t(`sandbox.ownDomain.title`),
        terms: () => [t(`sandbox.search.overviewDomain`)],
        shown: (reader) => reader.canShip,
    },
    // Maintainer-only like the routes behind it; the card hides itself below that.
    {
        id: `overview-disk`,
        slug: `overview`,
        title: () => t(`sandbox.sandboxStorageCard.heading`),
        terms: () => [t(`sandbox.search.overviewDisk`)],
        shown: (reader) => reader.canShip,
    },
    // Removing it, or leaving it for a member: the page's last card, for anyone who may open the page.
    {
        id: `overview-remove`,
        slug: `overview`,
        title: () => t(`sandbox.removeAsk.removeThis`),
        terms: () => [t(`sandbox.removeAsk.leaveThis`), t(`sandbox.search.overviewRemove`)],
    },

    // Agent: one card per setting, under the page's four categories (its `?section=`). Jobs is the page's default
    // category, which writes no param (SandboxAgent.vue), so its card names the category for the trail and no `part`.
    {
        id: `agent-model-setups`,
        slug: `agent`,
        partLabel: () => t(`sandbox.sandboxAgent.jobs`),
        title: () => t(`sandbox.agentModels.setups`),
        terms: () => [t(`sandbox.agentModels.howAutoChooses`), t(`sandbox.search.agentModelSetups`)],
    },
    // Instructions: told every turn, told per matching job, remembered, then brought over from elsewhere. The first card is
    // called Instructions like its category, so the result is named for the one setting it holds.
    {
        id: `agent-system-prompt`,
        ...INSTRUCTIONS,
        title: () => t(`sandbox.words.systemPrompt`),
        terms: () => [t(`sandbox.words.instructions`), t(`sandbox.search.agentSystemPrompt`)],
    },
    {
        id: `agent-skills`,
        ...INSTRUCTIONS,
        title: () => t(`sandbox.agentSkills.skills`),
        terms: () => [t(`sandbox.words.writeSkill`), t(`sandbox.search.agentSkills`)],
    },
    {
        id: `agent-memory`,
        ...INSTRUCTIONS,
        title: () => t(`sandbox.agentMemory.memory`),
        // Bringing memory over is this group's own dialog, so a search for it lands here.
        terms: () => [t(`sandbox.search.agentMemory`), t(`sandbox.agentMemory.bringMemoryOver`), t(`sandbox.search.agentMemoryImport`)],
    },
    // Tools, in the page's order: how it answers you (pages, voice), what it can find (documents, code), what a turn
    // costs (command output, what every request carries), how its edits are checked, how far it may delegate, and where
    // the heaviest of it runs.
    {
        id: `agent-chat-pages`,
        ...TOOLS,
        title: () => t(`sandbox.agentChatPages.group`),
        terms: () => [t(`sandbox.agentChatPages.title`), t(`sandbox.search.agentChatPages`)],
    },
    // The spoken half of hands-free; the listening half, this device's own switch, is Settings ▸ Voice.
    {
        id: `agent-voice`,
        ...TOOLS,
        title: () => t(`sandbox.agentVoice.group`),
        terms: () => [
            t(`sandbox.agentVoice.replies`),
            t(`sandbox.agentVoice.interrupt`),
            t(`sandbox.agentVoice.speed`),
            t(`sandbox.search.agentVoice`),
        ],
    },
    {
        id: `agent-voices`,
        ...TOOLS,
        title: () => t(`sandbox.agentVoice.voices`),
        terms: () => [t(`sandbox.agentVoice.addLanguage`), t(`sandbox.search.agentVoice`)],
    },
    {
        id: `agent-speech-provider`,
        ...TOOLS,
        title: () => t(`sandbox.agentVoice.providerGroup`),
        terms: () => [
            t(`sandbox.agentVoice.secret`),
            t(`sandbox.agentVoice.model`),
            t(`sandbox.agentVoice.cloudVoice`),
            t(`sandbox.search.agentSpeechProvider`),
        ],
    },
    {
        id: `agent-document-search`,
        ...TOOLS,
        title: () => t(`sandbox.agentDocumentSearch.group`),
        terms: () => [t(`sandbox.agentDocumentSearch.title`), t(`sandbox.search.agentDocumentSearch`)],
    },
    {
        id: `agent-code-search`,
        ...TOOLS,
        title: () => t(`sandbox.agentCodeSearch.codeSearch`),
        terms: () => [t(`sandbox.agentCodeSearch.projectMap`), t(`sandbox.search.agentCodeSearch`)],
    },
    {
        id: `agent-command-output`,
        ...TOOLS,
        title: () => t(`sandbox.agentCommandOutput.commandOutput`),
        terms: () => [t(`sandbox.agentCommandOutput.cleanCommandOutput`), t(`sandbox.search.agentCommandOutput`)],
    },
    {
        id: `agent-repo-checks`,
        ...TOOLS,
        title: () => t(`sandbox.agentRepoChecks.checksAfterEdits`),
        terms: () => [t(`sandbox.search.agentRepoChecks`)],
    },
    {
        id: `agent-offload`,
        ...TOOLS,
        title: () => t(`sandbox.agentOffload.title`),
        terms: () => [t(`sandbox.agentOffload.sessionsTitle`), t(`sandbox.search.agentOffload`)],
    },
    // Finishing: what happens once a job is done (delivery, the changelog), then what happens when one breaks,
    // then the two settings about time: idle chats and the clock schedules run by.
    {
        id: `agent-finished-work`,
        ...FINISHING,
        title: () => t(`sandbox.agentFinishedWork.finishedWork`),
        terms: () => [
            t(`sandbox.words.landFinishedWorkAutomatically`),
            t(`sandbox.words.saveVersionAcceptedWork`),
            t(`sandbox.agentFinishedWork.followOrigin`),
            t(`sandbox.search.agentFinishedWork`),
        ],
    },
    {
        id: `agent-commit-author`,
        ...FINISHING,
        title: () => t(`sandbox.agentCommitAuthor.group`),
        terms: () => [t(`sandbox.agentCommitAuthor.attribution`), t(`sandbox.agentCommitAuthor.yours`), t(`sandbox.search.agentCommitAuthor`)],
    },
    {
        id: `agent-changelog`,
        ...FINISHING,
        title: () => t(`sandbox.agentChangelog.changelog`),
        terms: () => [t(`sandbox.agentChangelog.releaseNotesInCommits`), t(`sandbox.search.agentChangelog`)],
    },
    {
        id: `agent-turn-breaks`,
        ...FINISHING,
        title: () => t(`sandbox.agentRecovery.turnBreaks`),
        terms: () => [t(`sandbox.agentRecovery.resumeTurnsAfterRestart`), t(`sandbox.search.agentTurnBreaks`)],
    },
    // The group's Advanced rows, each its own answer: landing on one opens Advanced, so the row named is there.
    {
        id: `agent-turn-handoff`,
        ...FINISHING,
        title: () => t(`sandbox.agentRecovery.handoff`),
        terms: () => [t(`sandbox.agentRecovery.handoffNote`)],
    },
    {
        id: `agent-memory-kill`,
        ...FINISHING,
        title: () => t(`chat.turnBreak.memoryKillEnding`),
        terms: () => [t(`sandbox.agentRecovery.memoryKillPolicyNote`)],
    },
    {
        id: `agent-failing-automation`,
        ...FINISHING,
        title: () => t(`sandbox.agentRecovery.stopFailingAutomation`),
        terms: () => [t(`sandbox.agentRecovery.consecutiveFailuresBeforeAutomation`)],
    },
    {
        id: `agent-clock`,
        ...FINISHING,
        title: () => t(`sandbox.agentClock.clock`),
        terms: () => [t(`sandbox.agentClock.scheduleTimesAreIn`), t(`sandbox.search.agentClock`)],
    },
    {
        id: `agent-findings`,
        ...FINISHING,
        title: () => t(`sandbox.agentFindings.group`),
        terms: () => [t(`agents.findingsTime.title`), t(`sandbox.search.agentFindings`)],
    },
    {
        id: `agent-when-away`,
        ...FINISHING,
        title: () => t(`sandbox.agentWhenAway.group`),
        terms: () => [t(`sandbox.agentWhenAway.carryOn`), t(`sandbox.agentWhenAway.questions`), t(`sandbox.search.agentWhenAway`)],
    },

    // Models has no card here: the page is one grid of providers, and the panel under it opens by `?open=`, which an
    // entry cannot name. The page's own words (sandbox.search.pages.models) find it.

    // Environment: the overlay card is the page itself (it shares the page's name and is drawn only once there is an
    // overlay), so its cards here are the hardware it needs, the engines, the copy a computer keeps, then taking the
    // sandbox out.
    {
        id: `environment-hardware`,
        slug: `environment`,
        title: () => t(`sandbox.environmentHardware.group`),
        terms: () => [t(`sandbox.environmentHardware.memory`), t(`sandbox.environmentHardware.processor`), t(`sandbox.search.environmentHardware`)],
    },
    {
        id: `environment-engines`,
        slug: `environment`,
        title: () => t(`sandbox.enginesCard.agentEngines`),
        terms: () => [t(`sandbox.search.environmentEngines`)],
    },
    {
        id: `environment-state-copy`,
        slug: `environment`,
        title: () => t(`sandbox.stateCopyCard.group`),
        terms: () => [t(`sandbox.stateCopyCard.what`), t(`sandbox.search.environmentStateCopy`)],
    },
    // Drawn from access/ (ExportCard.vue), for everyone: an owner-only note stands in for the panel below that.
    { id: `environment-export`, slug: `environment`, title: () => t(`sandbox.words.export`), terms: () => [t(`sandbox.search.environmentExport`)] },
    // The page Environment opens: copying from another of the reader's sandboxes, or from a file (access/ImportCard.vue).
    { id: `copy-from`, slug: `copy`, title: () => t(`sandbox.copy.from`), terms: () => [t(`sandbox.search.copyFrom`)] },
    { id: `copy-file`, slug: `copy`, title: () => t(`sandbox.importCard.import`), terms: () => [t(`sandbox.search.copyFile`)] },

    // Secrets: the page's own actions (adding one, the capabilities that hold the rest), then the keyrings on the
    // owner's computers it reaches. Every secret itself is a row of the page's list, found by the page's own filter.
    {
        id: `secrets-add`,
        slug: `secrets`,
        title: () => t(`sandbox.sandboxSecrets.addSecret`),
        terms: () => [t(`sandbox.sandboxSecrets.manageCapabilities`), t(`sandbox.search.secretsAdd`)],
    },
    {
        id: `secrets-keyrings`,
        slug: `secrets`,
        title: () => t(`sandbox.keyrings.title`),
        terms: () => [t(`sandbox.keyrings.pair`), t(`sandbox.search.secretsKeyrings`)],
    },

    // Access: who has access, people and bots, and what they are told (People, the page's default part, which writes no
    // param), the access they share (Shared access), and how browsers and programs get in (Ways in). A member sees People,
    // Passkeys and Previews; the rest is a maintainer's. Allowed has no card: it is a list, found by the page's own words.
    {
        id: `access-people`,
        slug: `access`,
        partLabel: () => t(`sandbox.sandboxAccess.partPeople`),
        title: () => t(`sandbox.sandboxAccess.people`),
        terms: () => [t(`sandbox.sandboxAccess.addPerson`), t(`sandbox.search.accessPeople`)],
    },
    // Who reads whose conversations: every member reads the house rule, Full access and the owner change it.
    {
        id: `access-conversations`,
        slug: `access`,
        partLabel: () => t(`sandbox.sandboxAccess.partPeople`),
        title: () => t(`sandbox.sealHouse.title`),
        terms: () => [t(`sandbox.sealHouse.rule`), t(`sandbox.sealHouse.mode.private`), t(`sandbox.sealHouse.mode.chooses`)],
    },
    {
        id: `access-shared`,
        slug: `access`,
        part: `shared`,
        partLabel: () => t(`sandbox.accessProfiles.title`),
        title: () => t(`sandbox.accessProfiles.title`),
        terms: () => [t(`sandbox.accessProfiles.add`), t(`sandbox.search.accessShared`)],
        shown: (reader) => reader.canShip,
    },
    {
        id: `access-bots`,
        slug: `access`,
        partLabel: () => t(`sandbox.sandboxAccess.partPeople`),
        title: () => t(`sandbox.accessServices.title`),
        terms: () => [t(`sandbox.accessServices.add`), t(`sandbox.search.accessBots`)],
        shown: (reader) => reader.canShip,
    },
    {
        id: `access-ai-notice`,
        slug: `access`,
        partLabel: () => t(`sandbox.sandboxAccess.partPeople`),
        title: () => t(`sandbox.sandboxAccess.aiNotice`),
        terms: () => [t(`sandbox.search.accessAiNotice`)],
        shown: (reader) => reader.canShip,
    },
    {
        id: `access-passkeys`,
        ...WAYS_IN,
        title: () => t(`sandbox.passkeysSection.passkeys`),
        terms: () => [t(`sandbox.words.addPasskey`), t(`sandbox.passkeysSection.requirePasskeyToOpen`), t(`sandbox.search.accessPasskeys`)],
    },
    // Every member reads who may open the previews; the owner alone changes it.
    {
        id: `access-previews`,
        ...WAYS_IN,
        title: () => t(`sandbox.previewGuardSection.title`),
        terms: () => [
            t(`sandbox.previewGuardSection.whoCanOpen`),
            t(`sandbox.previewGuardSection.panels`),
            t(`sandbox.previewGuardSection.all`),
            t(`sandbox.search.accessPreviews`),
        ],
    },
    {
        id: `access-signed-in-browsers`,
        ...WAYS_IN,
        title: () => t(`sandbox.sandboxAccess.signedInBrowsers`),
        terms: () => [t(`sandbox.sandboxAccess.signOutEverywhere`), t(`sandbox.search.accessSignedInBrowsers`)],
        shown: (reader) => reader.canShip,
    },
    {
        id: `access-api-tokens`,
        ...WAYS_IN,
        title: () => t(`shared.apiTokens`),
        terms: () => [t(`sandbox.controlTokensSection.mintToken`), t(`sandbox.search.accessApiTokens`)],
        shown: (reader) => reader.canShip,
    },

    // Roles: the name and voice of the one the page opens on, and whether a new chat is matched to one. The roles
    // themselves are the page's list.
    {
        id: `role-by-voice`,
        slug: `roles`,
        title: () => t(`sandbox.roleByVoice.group`),
        terms: () => [t(`sandbox.roleByVoice.answersTo`), t(`sandbox.search.roleByVoice`)],
    },
    {
        id: `role-voices`,
        slug: `roles`,
        title: () => t(`sandbox.agentVoice.voices`),
        terms: () => [t(`sandbox.agentVoice.addLanguage`), t(`sandbox.search.roleByVoice`)],
    },
    {
        id: `roles-new-chats`,
        slug: `roles`,
        title: () => t(`sandbox.sandboxRoles.newChats`),
        terms: () => [t(`sandbox.sandboxRoles.matchNewChatsTo`), t(`sandbox.search.rolesNewChats`)],
    },

    // Contacts: how other sandboxes see and find this one, then, on its Advanced side, what tunes a search for it, its own
    // domains, who vouches for it and its keys. Landing on any of those opens Advanced. The sandboxes it blocked are a list,
    // found by the page's words.
    {
        id: `contacts-card`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.profile.title`),
        terms: () => [t(`sandbox.contacts.profile.description`), t(`sandbox.contacts.profile.personal`), t(`sandbox.search.contactsCard`)],
    },
    {
        id: `contacts-keywords`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.profile.keywords`),
        terms: () => [t(`sandbox.contacts.profile.languages`)],
    },
    {
        id: `contacts-offers`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.profile.offers`),
        terms: () => [t(`sandbox.contacts.profile.offersHeader`)],
    },
    {
        id: `contacts-directory`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.listing.title`),
        terms: () => [t(`sandbox.contacts.listing.listed`), t(`sandbox.search.contactsDirectory`)],
    },
    {
        id: `contacts-domains`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.domains.title`),
        terms: () => [t(`sandbox.search.overviewDomain`)],
    },
    {
        id: `contacts-vouches`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.attestations.title`),
        terms: () => [t(`sandbox.contacts.attestations.ask`), t(`sandbox.search.contactsVouches`)],
    },
    {
        id: `contacts-security`,
        slug: `contacts`,
        title: () => t(`sandbox.contacts.security.title`),
        terms: () => [
            t(`sandbox.contacts.identity.key`),
            t(`sandbox.contacts.recovery.key`),
            t(`sandbox.contacts.recovery.recoverTitle`),
            t(`sandbox.search.contactsSecurity`),
        ],
    },

    // Privacy & safety ▸ Data protection: a stepped page whose first two steps are lists the daemon's report decides, so
    // neither is a card someone comes back to change. The documents are, behind the page's own `?step=`.
    {
        id: `data-protection-documents`,
        slug: `data-protection`,
        part: `documents`,
        partKey: `step`,
        title: () => t(`sandbox.dataProtection.step.documents`),
        terms: () => [
            t(`sandbox.dataProtection.document.ropa`),
            t(`sandbox.dataProtection.document.dpia`),
            t(`sandbox.dataProtection.document.toms`),
            t(`sandbox.search.dataProtectionDocuments`),
        ],
    },

    // Privacy & safety ▸ Privacy shield: the shield and everything it is told, then what the editor itself sends.
    // Trusted providers and learned datasets are cards of their own only while the shield is on, so they are found
    // through the card that turns it on rather than as answers that would land on nothing while it is off.
    {
        id: `privacy-shield-personal-data`,
        slug: `privacy-shield`,
        title: () => t(`sandbox.agentPrivacyShield.shieldPersonalData`),
        terms: () => [
            t(`sandbox.agentPrivacyShield.lookFor`),
            t(`sandbox.agentPrivacyShield.images`),
            t(`sandbox.agentPrivacyShield.names`),
            t(`sandbox.agentPrivacyShield.dictionaryTitle`),
            t(`sandbox.agentPrivacyShield.rules`),
            t(`sandbox.agentPrivacyShield.neverMasked`),
            t(`sandbox.agentPrivacyShield.try.title`),
            t(`sandbox.agentPrivacyShield.trustedProviders`),
            t(`sandbox.agentPrivacyShield.datasets`),
            t(`sandbox.search.privacyShieldPersonalData`),
        ],
    },
    {
        id: `privacy-shield-analytics`,
        slug: `privacy-shield`,
        title: () => t(`sandbox.privacyShieldPage.sentToIntentic`),
        terms: () => [t(`sandbox.analytics.title`), t(`sandbox.search.privacyShieldAnalytics`)],
    },

    // Privacy & safety ▸ Guardrails: the posture over everything, then each group of use cases in the page's order, with
    // the policy the judge reads after the sandbox's own and the owner's own triggers after the world's.
    {
        id: `guardrails-posture`,
        slug: `guardrails`,
        title: () => t(`sandbox.guardrails.posture.group`),
        terms: () => [t(`sandbox.guardrails.posture.comfort.title`), t(`sandbox.guardrails.posture.secure.title`), t(`sandbox.search.guardrailsPosture`)],
    },
    {
        id: `guardrails-exceptions`,
        slug: `guardrails`,
        title: () => t(`sandbox.guardrails.exceptions.group`),
        terms: () => [t(`sandbox.guardrails.exceptions.allowed`), t(`sandbox.search.guardrailsExceptions`)],
    },
    {
        id: `guardrails-sandbox`,
        slug: `guardrails`,
        title: () => t(`sandbox.guardrails.group.sandbox`),
        terms: () => [
            useCaseTitle(`sandbox.commands`),
            useCaseTitle(`sandbox.installs`),
            useCaseTitle(`sandbox.manage`),
            useCaseTitle(`sandbox.restart`),
            t(`sandbox.agentSafetyRules.whatGetsStopped`),
            t(`sandbox.search.guardrailsJudge`),
            t(`sandbox.search.guardrailsProjectInstalls`),
        ],
    },
    {
        id: `guardrails-policy`,
        slug: `guardrails`,
        title: () => t(`sandbox.agentSafetyPolicy.safetyPolicy`),
        terms: () => [t(`sandbox.search.guardrailsPolicy`)],
    },
    ...([`computers`, `secrets`, `agents`, `capabilities`] as const).map((group) => ({
        id: `guardrails-${group}`,
        slug: `guardrails`,
        title: () => groupTitle(group),
        terms: () => (GUARDRAIL_GROUPS.find((entry) => entry.key === group)?.useCases ?? []).map(useCaseTitle),
    })),
    {
        id: `guardrails-world`,
        slug: `guardrails`,
        title: () => t(`sandbox.guardrails.group.world`),
        terms: () => [
            useCaseTitle(`outward.actions`),
            useCaseTitle(`outside.strangers`),
            useCaseTitle(`outside.risky`),
            t(`sandbox.search.guardrailsOutsideActions`),
        ],
    },
    {
        id: `guardrails-admission`,
        slug: `guardrails`,
        title: () => t(`sandbox.guardrails.group.starts`),
        terms: () => [
            t(`sandbox.guardrails.admission.listener`),
            t(`sandbox.guardrails.admission.event`),
            t(`sandbox.guardrails.admission.schedule`),
            t(`sandbox.guardrails.admission.workspace`),
            t(`sandbox.guardrails.admission.workflow`),
            t(`sandbox.search.guardrailsAdmission`),
        ],
    },
    {
        id: `guardrails-money`,
        slug: `guardrails`,
        title: () => t(`sandbox.guardrails.group.money`),
        terms: () => [useCaseTitle(`payments`), t(`sandbox.guardrails.cap.title`), t(`sandbox.search.guardrailsMoney`)],
    },

    // Privacy & safety ▸ Keeping: the periods its Simple side draws, then on its Advanced side what is kept while agents
    // work and how the audit trail is kept (AuditKeeping.vue, drawn on this page). Landing on either of the last two opens
    // Advanced.
    {
        id: `retention-periods`,
        slug: `retention`,
        title: () => t(`sandbox.retention.title`),
        terms: () => [
            t(`sandbox.retention.transcripts`),
            t(`sandbox.retention.restorePoints`),
            t(`sandbox.retention.finishedAgents`),
            t(`sandbox.search.retentionPeriods`),
        ],
    },
    {
        id: `retention-working`,
        slug: `retention`,
        title: () => t(`sandbox.retention.working`),
        terms: () => [
            t(`sandbox.retention.heldCheckouts`),
            t(`sandbox.retention.privacyVault`),
            t(`sandbox.retention.caches`),
            t(`sandbox.retention.rawOutput`),
            t(`sandbox.retention.activity`),
            t(`sandbox.retention.screenshots`),
            t(`sandbox.retention.recordings`),
            t(`sandbox.retention.cameraFrames`),
            t(`sandbox.search.retentionWorking`),
        ],
    },
    {
        id: `retention-audit`,
        slug: `retention`,
        title: () => t(`sandbox.retention.auditKeeping`),
        terms: () => [
            t(`sandbox.retention.audit`),
            t(`sandbox.sandboxAudit.readsTitle`),
            t(`sandbox.sandboxAudit.forwardTitle`),
            t(`sandbox.search.retentionAudit`),
        ],
    },

    // Records (Agent runs, Security & changes, Usage) are read and never set: found by their pages' names alone.
];
