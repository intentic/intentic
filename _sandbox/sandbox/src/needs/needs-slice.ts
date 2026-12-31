import { askedAudience, OPERATORS } from "../push/push-audience.js";
import { gateYeses, type GateYeses, ledgerOf } from "../approvals/approval-decisions.js";
import { opt } from "../opt.js";
import { childActor } from "../auth/principal.js";
import { turnOperates } from "../auth/scope/turn-reader.js";
import { changeConnection, uninstallConnection } from "../hub/connection-install.js";
import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { envSuffix } from "@intentic/sandbox-contract/policy/capability-env";
import { orgNeedRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { orgAdministers } from "@intentic/sandbox-contract/schemas/organisation";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { REQUEST_FIELDS } from "@intentic/sandbox-contract/events/transcript";
import { gateCardOf, settledCardFrames } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import { grantSite, isOpenNeed, type Need } from "@intentic/sandbox-contract/schemas/needs";
import { isGateNeed } from "@intentic/sandbox-contract/schemas/queued-need";
import type { Logger } from "pino";
import { capabilityCtx } from "../capabilities/capability.js";
import { contributionEnv, contributionFor, contributionRegistry, contributionSecretFields } from "../capabilities/contributions.js";
import { connectableEntries } from "../capabilities/offers/connectable.js";
import { registry } from "../capabilities/registry.js";
import type { CompositionCore, Services } from "../composition.js";
import { liveRequestRun } from "../conversations/actor/card-deps.js";
import { expectWords, liveRunOf } from "../conversations/actor/conversation-holdings.js";
import { turnStandingOf } from "../conversations/actor/turn-standing.js";
import { conversationProfile } from "../conversations/registry/agents-store.js";
import { isOver } from "../conversations/registry/archive.js";
import { appDeclaration, declareApp, removeApp } from "../environment/apps/apps.js";
import { approvedBlock, declaredNix, readNixCoverage } from "../environment/nix/nix-coverage.js";
import { approveDraft, proposeDraft, rejectDraft, removeFromEnvironment, toolStanding } from "../environment/environment.js";
import { composeEnvironment } from "../environment/overlay.js";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { versionedRepoWrite } from "../seams/config-commits/settings-versions.js";
import { deliverWake } from "../seams/wake-delivery.js";
import { oweToListenerChannel } from "../extensions/listener/listener-outbox.js";
import { maySeePhone } from "../phones/rules/phone-reach.js";
import { awaitingResolved, needRaised, needResolved, phoneChangeAsked } from "../push/notifications.js";
import { defineSlice } from "../seams/slice.js";
import { capabilityNeed } from "./kinds/capability-need.js";
import { automationNeed } from "./kinds/automation-need.js";
import { environmentNeed } from "./kinds/environment-need.js";
import { rebuildUnasked } from "./rebuild-unasked.js";
import { instructionNeed, type InstructionNeedDeps } from "./kinds/instruction-need.js";
import { claimNeed } from "./kinds/claim-need.js";
import { contactNeedsOf } from "./kinds/contacts/contact-needs.js";
import type { OrgSeams } from "./org-asks.js";
import { deployNeed } from "./kinds/deploy-need.js";
import { addStackSecrets, pairedDevice, stackGrantFor } from "../secrets/stack-grants/stack-grants.js";
import { routeNeedOf } from "./kinds/route-need.js";
import { redirectNeedOf } from "./kinds/redirect-need.js";
import { projectOfRemote } from "../account-routing/account-outbox.js";
import { holderOf } from "../account-routing/project-claims.js";
import { claimedHere } from "../system/project-claims.js";
import { resolveRealWithin } from "../workspace/files/workspace-files-paths.js";
import { undefinedIfMissing } from "@intentic/base/errors";
import { refuseInvalidAutomation, saveAutomation } from "../automations/automation-save.js";
import { checkWatchSource } from "../automations/watch/contributed-check.js";
import { catalogWatchKinds } from "../automations/watch/watch-kinds.js";
import { grantNeed } from "./kinds/grant-need.js";
import { hostPowerNeed, type HostPowerNeedDeps } from "./kinds/host-power-need.js";
import { phoneRulesNeed } from "./kinds/phone-rules-need.js";
import { wslMemoryNeed } from "./kinds/wsl-memory-need.js";
import { runDeviceAgentFlow } from "../hosts/device-reports.js";
import { releaseNeed } from "./kinds/release-need.js";
import { keepOnDevice } from "./kinds/secret-keep-on.js";
import { type GuardStart, secretNeed } from "./kinds/secret-need.js";
import { startGuard } from "../secrets/guards/host-guards.js";
import { noteStored } from "../secrets/notes/note-stored.js";
import { needChannelOf, needChannelText } from "./need-channel.js";
import { ensureVisitorChatRole, visitorRoleHeld } from "../roles/visitor-chat.js";
import { strangersOf } from "../automations/fire/wake-source.js";
import type { NeedKinds } from "./need-kinds.js";
import { createNeeds, type Needs, type NeedsDeps } from "./needs.js";
import { gateNeedsOver, queuedNeed } from "./queued/queued-need.js";
import { askAnswered, standingOver } from "../conversations/asks/ask-calls.js";
import type { GateNeeds } from "../guard/queue/queued-asks.js";
import { fileNeedsStore, needsDocument } from "./needs-store.js";
import { type KeepSecretAnswer, keepSecretAnswer } from "./secret-answer.js";
import { guardrailsNeedSeams } from "./unasked.js";

// How long one browser may take to say which sites it allows before the last answer stands, so a sleeping laptop never
// stalls the needs check.
const SITE_CHECK_TIMEOUT_MS = 3_000;
// How long a computer is given to describe itself again after a host-power card changed its settings.
const POWER_REFRESH_MS = 8_000;

// The needs service as the daemon composes it: each kind over the subsystem that owns what
// it asks for, and the lifecycle over the turn engine's doors. Every seam reads the finished Services when it is called,
// never when this is built, since a need is raised and met long after boot.

export interface NeedsSlice {
    readonly needs: Needs;
    // The needs as the gates that ask a person read and write them (guard/queue/queued-asks.ts), over the same store.
    readonly gateNeeds: GateNeeds;
    // Stores a value a person gave as the answer to a question, and answers its name (secret-answer.ts).
    readonly secretAnswer: KeepSecretAnswer;
}

interface NeedsSliceDeps {
    readonly workspaceRoot: string;
    readonly historyRoot: string;
    readonly logger: Logger;
    readonly whole: () => Services;
}

// What a cli connection can do before its variables load on the next turn: each variable assigned from the references
// its template would have expanded, which the Claude Code loop substitutes at execution. A template that percent-encodes
// a credential cannot carry a reference (the braces would be encoded), so a connection with one is left to the next turn.
const usableNow = async (services: Services, capability: Capability): Promise<readonly string[]> => {
    if (capability.kind !== "cli") {
        return [];
    }
    const connector = contributionFor(await contributionRegistry(services), "cli", capability.config);
    if (connector === undefined || connector.spec.kind !== "cli") {
        return [];
    }
    const secrets = contributionSecretFields(connector.spec);
    const encoded = Object.values(connector.spec.env).some((template) => [...secrets].some((field) => template.includes(`\${${field}:uri}`)));
    if (encoded) {
        return [];
    }
    const config = Object.fromEntries(
        Object.entries(capability.config).map(([key, value]) => [key, secrets.has(key) ? `{{secret:${capability.id}/${key}}}` : String(value ?? "")]),
    );
    const suffix = envSuffix(capability.id);
    return Object.entries(contributionEnv(connector.spec, config)).map(([key, value]) => `${key}_${suffix}=${value}`);
};

// The repository an AGENTS.md on the main tree belongs to, and its path there: a top-level folder that is a repository
// of its own (agentWorktrees.mainDir), else the workspace root's.
const repoOfFile = async (workspaceRoot: string, file: string): Promise<{ readonly repo: string; readonly path: string }> => {
    const [top = "", ...rest] = file.split("/");
    return rest.length > 0 && (await pathExists(join(workspaceRoot, top, ".git"))) ? { repo: top, path: rest.join("/") } : { repo: "root", path: file };
};

// An AGENTS.md on the main tree, through the escape guard: a path, or a symlinked folder, that leads out of the
// workspace is refused rather than read or written. A write is committed on its own in that file's repository.
const mainTreeFiles = (workspaceRoot: string, whole: NeedsSliceDeps["whole"]): InstructionNeedDeps => {
    const within = async (file: string): Promise<string> => {
        const resolved = await resolveRealWithin(workspaceRoot, file);
        if (resolved === undefined) {
            throw new Error(`${file} leads outside the workspace`);
        }
        return resolved.path;
    };
    return {
        read: async (file) => readFile(await within(file), "utf8").catch(undefinedIfMissing),
        write: async (file, text, subject) => {
            const at = await within(file);
            const { repo, path } = await repoOfFile(workspaceRoot, file);
            return versionedRepoWrite(whole(), repo, path, subject, () => writeFile(at, text));
        },
        // The root itself is no path inside it (resolveWithin), so it is named here.
        folder: async (file) => {
            const at = dirname(file) === "." ? workspaceRoot : (await resolveRealWithin(workspaceRoot, dirname(file)))?.path;
            return at !== undefined && (await stat(at).catch(undefinedIfMissing))?.isDirectory() === true;
        },
    };
};

// A secret need over the finished services: the registry, the stores a value is kept in, and the keyrings.
const secretNeedOf = (whole: NeedsSliceDeps["whole"]) =>
    secretNeed({
        registry: () => whole().secretRegistry(),
        keep: (name, value) => whole().sandboxSecrets.set(name, value),
        deviceHeld: async () => (await whole().deviceSecrets.listed()).map((entry) => entry.pointer.name),
        keepOn: (name, value, keepOn) => keepOnDevice(whole(), name, value, keepOn),
        startGuard: (name, hosts) => startHostGuard(whole(), name, hosts),
        // An agent's group is its own pick: one a person made stays (secrets/notes/secret-notes.ts).
        note: (name, about, group) => noteStored(whole(), name, { about, group: group === undefined ? undefined : { name: group, by: "agent" } }),
    });

// An unreadable or unwritable guard file is answered as failed, never read as every guard off: the value is still stored,
// and the agent is told its guard is off and how to turn it on.
const startHostGuard = async (services: Pick<Services, "hostGuards" | "secretHostGuards">, name: string, hosts: readonly string[]): Promise<GuardStart> => {
    try {
        return await startGuard(services.secretHostGuards, services.hostGuards, name, hosts);
    } catch {
        // answered as "failed", which the agent reads; the value is stored either way.
        return "failed";
    }
};

// A secret given as an answer, over the same stores a secret need writes; its guard has to be on, so one that cannot be
// set throws rather than being answered as failed.
const secretAnswerOf = (whole: NeedsSliceDeps["whole"]): KeepSecretAnswer =>
    keepSecretAnswer({
        names: async () => [...(await whole().secretRegistry()).map(({ name }) => name), ...(await whole().deviceSecrets.listed()).map(({ pointer }) => pointer.name)],
        guard: async (name) => {
            await startGuard(whole().secretHostGuards, whole().hostGuards, name, []);
        },
        keep: (name, value) => whole().sandboxSecrets.set(name, value),
        note: (name, about) => noteStored(whole(), name, { about }),
        now: Date.now,
    });

// An environment need over the overlay's drafts and approvals (environment/environment.ts), and the rebuild a yes the
// owner's guardrails gave starts (rebuild-unasked.ts).
const environmentNeedOf = (whole: NeedsSliceDeps["whole"]) =>
    environmentNeed({
        propose: (tool, steps) => proposeDraft(whole(), tool, steps),
        approve: (tool) => approveDraft(whole(), tool),
        reject: (tool) => rejectDraft(whole(), tool),
        standing: (subject) => toolStanding(whole(), subject),
        composedHash: async () => (await composeEnvironment(whole()))?.hash,
        rebuildUnasked: (hash) => rebuildUnasked(whole(), hash),
        declareApp: (manager, name, conversationId) => declareApp(whole(), manager, name, conversationId),
        appDeclaration: (name) => appDeclaration(whole(), name),
        removeApp: (name) => removeApp(whole(), name),
        approvedBlock: (name) => approvedBlock(whole(), name),
        coverage: () => readNixCoverage(whole()),
        declaredNix: () => declaredNix(whole()),
        retire: async (block) => {
            await removeFromEnvironment(whole(), block);
        },
    });

// The needs about the owner's own devices. A computer's two read its facts as the hub holds them and run their agent op as
// the Devices view does; a change to a phone's rules is raised only about a phone everyone its conversation acts for may see.
const deviceNeedsOf = (whole: NeedsSliceDeps["whole"]): Pick<NeedKinds, "host-power" | "wsl-memory" | "phone-rules"> => {
    const computer: HostPowerNeedDeps = {
        facts: (device) => whole().hostHub.state(device).facts,
        online: (device) => whole().hostHub.online(device),
        runAgentFlow: (device, flow) => runDeviceAgentFlow(whole(), device, flow),
        refresh: (device) => whole().hostHub.refresh(device, POWER_REFRESH_MS),
    };
    return {
        "host-power": hostPowerNeed(computer),
        "wsl-memory": wslMemoryNeed(computer),
        "phone-rules": phoneRulesNeed({
            phoneRules: {
                propose: (phone, rules) => whole().phoneRules.propose(phone, rules),
                replaceRules: (phone, before, rules) => whole().phoneRules.replaceRules(phone, before, rules),
            },
            mayAsk: (conversationId, phone) => maySeePhone(whole(), conversationId, phone),
        }),
    };
};

// A gate's need over the gates' own records, and the bound owner a payment waits on (only where people sign in: a loopback
// daemon's one person answers).
const gateNeedsOf = (whole: NeedsSliceDeps["whole"], logger: NeedsSliceDeps["logger"], yeses: GateYeses): Pick<NeedKinds, "queued" | "asked"> => {
    const handler = queuedNeed({
        yeses,
        answered: (need, outcome) => askAnswered(whole(), need, outcome),
        ownerEmail: async () => (whole().auth === undefined ? undefined : await whole().ownerEmail()),
        over: (conversationId) => liveRunOf(whole().conversations, conversationId) === undefined && isOver(whole().agents, conversationId) === true,
        logger,
    });
    return { queued: handler, asked: handler };
};

// A frame raised outside the turn's own pump, for its run and, by hand, its actor.
const pushFrame =
    (whole: NeedsSliceDeps["whole"]) =>
    (conversationId: string, frame: AgentEvent): void => {
        liveRunOf(whole().conversations, conversationId)?.push(frame);
        void whole().conversations.send(conversationId, { kind: "frame", frame });
    };

// Draws a need in its conversation's live turn: a gate's ask as its card, once per run, so a turn that finds it open again
// shows it too; any other as itself.
const drawNeed =
    (whole: NeedsSliceDeps["whole"]) =>
    (need: Need): void => {
        const card = gateCardOf(need);
        const rows = liveRunOf(whole().conversations, need.conversationId)?.rows ?? [];
        if (card === undefined || !rows.some((row) => REQUEST_FIELDS.some((field) => row[field]?.requestId === need.id))) {
            pushFrame(whole)(need.conversationId, card ?? { kind: "need", need });
        }
    };

// The organisation as the needs reach it (org-asks.ts): what its policy holds, and its admins on the platform. An ask
// names whoever's conversation it is, so an admin sees who it is for.
const orgSeamsOf = (whole: NeedsSliceDeps["whole"]): OrgSeams => ({
    holder: async (kind) => {
        const refusal = orgNeedRefusal(await whole().orgPolicy.current(), kind);
        return refusal === undefined ? undefined : { org: refusal.org, section: refusal.section };
    },
    administers: async (email) => orgAdministers(await whole().orgPolicy.current(), email),
    ask: async ({ id, conversationId, title, why }, section) => {
        const services = whole();
        const by = services.agents.entry(conversationId)?.social.owner?.email ?? (await services.ownerEmail()) ?? "";
        return services.orgAsk({ ask: { section, need: id, title: title.slice(0, 200), by, ...opt("why", why) } });
    },
    withdraw: (id) => whole().orgAsk({ withdraw: id }),
    heard: () => whole().orgPolicy.heard(),
});

// A need stopped waiting, however: its ask's card settles, whoever waits on the conversation's cards is told as of any other
// (domain event `card.settled`), and its lock-screen ask is replaced on the devices it showed on (push.ts `withdraw`).
const needSettled =
    (whole: NeedsSliceDeps["whole"]): NeedsDeps["settled"] =>
    (need) => {
        const { id: requestId, conversationId } = need;
        whole().events.publish("need.settled", { conversationId, need: requestId });
        if (gateCardOf(need) === undefined) {
            void whole().pushSender.withdraw(needResolved(need));
            return;
        }
        for (const frame of settledCardFrames(need)) {
            pushFrame(whole)(conversationId, frame);
        }
        whole().events.publish("card.settled", { conversationId, requestId });
        void whole().pushSender.withdraw(awaitingResolved(conversationId, requestId));
    };

// A raised need's push, to the people the conversation's asks wait on (push/push-audience.ts), and its words in the
// channel the conversation came from, where its person may be the only place it reaches them.
// (2026-11-22) A host-power card is about one of the owner's own computers, and only a maintainer may answer it
// (kinds/host-power-need.ts `mayAnswer`): it goes to the sandbox's operators, never to the conversation's other people,
// and never into the channel it came from, where nobody could act on it. (2026-11-26) A wsl-memory card is the same: the
// owner's PC, a maintainer's answer. So is a change to a phone's rules, which its manager is told of whatever tab they
// left open somewhere, as they are of more time asked for (phones/rules/phone-rules-slice.ts).
// A gate's ask is told as the card it is drawn as, as every card a turn raises is (push/awaiting-detail.ts).
const notifyNeed =
    (whole: NeedsSliceDeps["whole"], logger: NeedsSliceDeps["logger"]): NeedsDeps["notify"] =>
    (need) => {
        const services = whole();
        const card = gateCardOf(need);
        if (card !== undefined) {
            const { conversationId, subject } = need;
            const insist = subject.kind === "asked" ? subject.insist : undefined;
            services.events.publish("turn.awaiting", { conversationId, awaiting: card.kind, requestId: need.id, ...opt("insist", insist) });
            return;
        }
        const entry = services.agents.entry(need.conversationId);
        const raised = needRaised(need, entry?.social.title?.text);
        if (need.subject.kind === "phone-rules") {
            void services.pushSender.notify(phoneChangeAsked(need, need.subject.phone), OPERATORS);
            return;
        }
        if (need.subject.kind === "host-power" || need.subject.kind === "wsl-memory") {
            void services.pushSender.notifyIfAway(raised, OPERATORS);
            return;
        }
        void services.pushSender.notifyIfAway(raised, askedAudience((id) => services.agents.entry(id), need.conversationId));
        const origin = entry?.identity.origin;
        void (async () => {
            const channel = needChannelOf(origin, origin === undefined ? undefined : await strangersOf(services, origin.provider));
            if (channel !== undefined) {
                await oweToListenerChannel(services, channel, needChannelText(need));
            }
        })().catch((error: unknown) =>
            logger.warn({ err: error, conversationId: need.conversationId, provider: origin?.provider }, "needs: the ask could not be journalled for its channel"),
        );
    };

// Whether any of the person's browsers allows `site`, by the facts the hub holds (a sleeping one answers what it said
// last). `fresh` asks each one again first, each within the site-check timeout.
const browsersAllow = async (services: Services, site: string, fresh: boolean): Promise<boolean> => {
    const browsers = (await services.capabilities.list()).filter((capability) => capability.kind === "webext");
    if (fresh) {
        await Promise.all(browsers.map((browser) => services.webextHub.refresh(browser.id, SITE_CHECK_TIMEOUT_MS)));
    }
    return browsers.some((browser) => services.webextHub.state(browser.id).facts?.grants.some((grant) => grantSite(grant.origin) === site) === true);
};

// The runtime domains whose change can meet an open need: a connection, a grant, a browser's sites, a machine.
const WORLD_DOMAINS: ReadonlySet<string> = new Set(["capabilities", "grants", "webext", "hosts"]);

// One pass's site answers (2026-10-20). Only the boot and fallback passes ask the browsers again, once per pass: a pass
// a change started reads the facts that change brought (a browser's grants-changed push refreshes first).
const passSiteChecks = (whole: NeedsSliceDeps["whole"]) => {
    let answers = new Map<string, boolean>();
    let fresh = false;
    return {
        begin: (passIsFresh: boolean): void => {
            answers = new Map();
            fresh = passIsFresh;
        },
        siteAllowed: async (site: string): Promise<boolean> => {
            const cached = answers.get(site);
            if (cached !== undefined) {
                return cached;
            }
            const allowed = await browsersAllow(whole(), site, fresh);
            fresh = false;
            answers.set(site, allowed);
            return allowed;
        },
    };
};

// What makes a needs pass run now rather than on the fallback timer (2026-10-20): the runtime domains above, a secret
// stored anywhere, a keyring read that may list a new entry, and conversations filed away or gone, whose approval cards go
// with them.
const worldChangesOf =
    (whole: NeedsSliceDeps["whole"], logger: NeedsSliceDeps["logger"]): NonNullable<NeedsDeps["subscribeWorldChanges"]> =>
    (recheck) => {
        const services = whole();
        const stops = [
            onRuntimeChange((domains) => {
                if (domains.some((domain) => WORLD_DOMAINS.has(domain))) {
                    recheck();
                }
            }, logger),
            services.onSecretsChanged(recheck),
            services.keyringLink.onRefreshed(() => recheck()),
            services.events.subscribe("conversations.archived", () => recheck()),
            services.events.subscribe("conversations.forgotten", () => recheck()),
        ];
        return () => {
            for (const stop of stops) {
                stop();
            }
        };
    };

const createNeedsSlice = ({ workspaceRoot, historyRoot, logger, whole }: NeedsSliceDeps): NeedsSlice => {
    const capabilities = (): Promise<readonly Capability[]> => whole().capabilities.list();
    const secret = secretNeedOf(whole);
    const sites = passSiteChecks(whole);
    const store = fileNeedsStore(join(workspaceRoot, needsDocument.path));
    const yeses = gateYeses(ledgerOf(historyRoot));
    const needs = createNeeds({
        store,
        kinds: {
            capability: capabilityNeed({
                entries: () => connectableEntries(whole()),
                capabilities,
                status: (capability) => registry[capability.kind].status(capabilityCtx(whole()), capability.id, capability.config),
                gates: () => whole().credentialGates.list(),
                usableNow: (capability) => usableNow(whole(), capability),
                change: (capability, changes) => changeConnection(whole(), capabilityCtx(whole()), capability, changes),
                remove: (capability) => uninstallConnection(whole(), capabilityCtx(whole()), capability),
            }),
            secret,
            grant: grantNeed({
                capabilities,
                roles: () => whole().roles.list(),
                profiles: () => whole().accessProfiles.list(),
                wearRole: async (conversationId, role) => (await whole().agents.wearRole(conversationId, role)) !== undefined,
                siteAllowed: sites.siteAllowed,
            }),
            release: releaseNeed({
                gates: () => whole().credentialGates.list(),
                grants: () => whole().grants,
                exists: async (subject) =>
                    (await capabilities()).some((capability) => capability.id === subject) ||
                    (await whole().secretRegistry()).some((stored) => stored.name === subject),
            }),
            environment: environmentNeedOf(whole),
            automation: automationNeed({
                refuse: (automation) => refuseInvalidAutomation(whole(), automation),
                // Made by the conversation that proposed it: its people hear what the automation finds.
                save: async (automation, conversationId, visitorFolders) => {
                    if (visitorFolders !== undefined) {
                        // Before the save, which makes the role with the whole workspace to read where nothing holds it.
                        await ensureVisitorChatRole(whole().roles, whole().accessProfiles, visitorFolders);
                    }
                    await saveAutomation(whole(), automation, childActor(conversationId));
                },
                stored: async (id) => whole().automations.get(id),
                visitorRoleHeld: () => visitorRoleHeld(whole().accessProfiles),
                firstCheck: async (automation) => {
                    if (automation.source === undefined) {
                        return undefined;
                    }
                    const checked = await checkWatchSource(whole(), automation.source, { automation });
                    return { pass: checked.pass, saw: checked.pass ? checked.output : checked.detail, at: Date.now() };
                },
                watchKind: async (source) => (await catalogWatchKinds(whole())).find((kind) => kind.id === source.kind),
            }),
            // On the main tree, the owner's own copy, never a conversation's checkout.
            instruction: instructionNeed(mainTreeFiles(workspaceRoot, whole)),
            ...deviceNeedsOf(whole),
            // The platform's directory, asked over the connect token; the claim itself is the owner's press.
            claim: claimNeed({
                normalize: projectOfRemote,
                claimedHere: () => claimedHere(whole().config),
                holder: (project) => holderOf(whole().config, project),
                ownerEmail: () => whole().ownerEmail(),
            }),
            // A person's leave to route as them into another sandbox; the pairing itself is their press.
            route: routeNeedOf(whole),
            redirect: redirectNeedOf(whole),
            ...contactNeedsOf(whole),
            // A managed stack's secrets, granted by the owner's press into the auth root a managed deploy reads
            // (secrets/stack-grants/stack-grants.ts).
            deploy: deployNeed({
                device: (device) => pairedDevice(whole(), device),
                grantFor: (ref) => stackGrantFor(whole().grants, ref),
                gated: async () => (await whole().credentialGates.list()).map(({ subject }) => subject),
                grant: (ref, secrets, by) => addStackSecrets(whole().grants, ref, secrets, by),
            }),
            ...gateNeedsOf(whole, logger, yeses),
        },
        logger,
        raisingConversation: (named) => liveRequestRun(whole().conversations)(named)?.conversationId,
        standingOf: (conversationId) => turnStandingOf(whole().conversations, conversationId),
        isLive: (conversationId) => liveRunOf(whole().conversations, conversationId) !== undefined,
        draw: drawNeed(whole),
        show: (conversationId, shown) => void whole().conversations.send(conversationId, { kind: "needs-shown", needs: shown }),
        notify: notifyNeed(whole, logger),
        settled: needSettled(whole),
        // compat(state<1.468.0): the calls the guardrails queued there, pinned as they are found.
        adopt: () => yeses.adopt(async () => (await store.all()).filter(isGateNeed).filter(isOpenNeed)),
        steer: async (conversationId, prompt) => (await whole().turns.steer(conversationId, { text: prompt, voice: "sandbox" })) === true,
        wake: async (conversationId, prompt) => {
            const services = whole();
            const entry = services.agents.entry(conversationId);
            if (entry === undefined) {
                return undefined;
            }
            const receipt = await deliverWake(
                { turns: services.turns },
                { conversationId, prompt, voice: "sandbox", source: "needs", profile: conversationProfile(entry) },
            );
            if (!("delivered" in receipt)) {
                logger.warn({ conversationId, receipt }, "needs: the conversation took nothing");
                return undefined;
            }
            return receipt.delivered === "queued" ? "queued" : "turn";
        },
        waking: (conversationId) => expectWords(whole().conversations, conversationId, "needs", "sandbox"),
        continueWhenMet: async () => (await whole().sandboxSettings.get()).continueWhenNeedMet,
        ...guardrailsNeedSeams(
            () => whole().guardrails,
            (conversationId) => turnOperates(whole(), conversationId),
        ),
        org: orgSeamsOf(whole),
        provideSecret: (need, value, given) => secret.provide(need, value, given),
        onTurnEnded: (listener) => whole().events.subscribe("run.settled", ({ conversationId }) => listener(conversationId)),
        beginCheckPass: sites.begin,
        subscribeWorldChanges: worldChangesOf(whole, logger),
    });
    return {
        needs,
        gateNeeds: gateNeedsOver({ store, needs, yeses, standing: standingOver(whole), push: pushFrame(whole), draw: drawNeed(whole) }),
        secretAnswer: secretAnswerOf(whole),
    };
};

export const needsSlice = defineSlice<NeedsSlice>({
    build: ({ config, workspace, logger, whole }: Pick<CompositionCore, "config" | "workspace" | "logger" | "whole">) =>
        createNeedsSlice({ workspaceRoot: workspace.root, historyRoot: config.historyRoot, logger, whole }),
});
