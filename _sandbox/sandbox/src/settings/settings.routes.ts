import { settingsContract } from "@intentic/sandbox-contract/contracts/settings.contract";
import { withPlacements } from "@intentic/sandbox-contract/models/model-setups";
import { servedModelRoles, wornRoles } from "../capabilities/extension-inventory/declared-roles.js";
import { settingsDiff } from "../audit/settings-diff.js";
import { noteAudit } from "../audit/audit-http.js";
import { requireMaintainer } from "../auth/owner-gates.js";
import { join } from "node:path";
import { implement, ORPCError } from "@orpc/server";
import { forkablePrompt, intenticSystemPrompt } from "../agent/prompt/intentic-prompt.js";
import { presetSystemPrompt } from "../agent/prompt/preset-prompt.js";
import { nightHoursOf, whenAwayAsked } from "@intentic/sandbox-contract/schemas/night-hours";
import type { ServedWhenAway, WhenAway } from "@intentic/sandbox-contract/schemas/when-away";
import type { GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";
import { namedRoles } from "@intentic/sandbox-contract/schemas/roles";
import type { SandboxSettings, ServedSettings } from "@intentic/sandbox-contract/schemas/settings";
import { withAwayQuestions } from "../agent/away/away.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { opt, present } from "../opt.js";
import { readInputSavings } from "../logs/filter-stats.js";
import { declaredRepoChecks, earlierDeclarations, readRepoDeclaration, summariesOf } from "../rules/repo-checks.js";
import { readTurnExperiments } from "../usage/turn-experiments.js";
import { createAiLiteracyRoutes } from "./ai-literacy.routes.js";
import { createAudienceRoutes } from "./audience.routes.js";
import { memberOf } from "./member-of.js";
import { fileMemberGettingStarted, memberGettingStartedDocument, type MemberGettingStarted } from "./member-getting-started.js";
import { createCommitIdentityRoutes } from "./commit-identity.routes.js";
import { createOwnJobRoutes } from "./own-job.routes.js";
import { saveSettings } from "../compliance/save-settings.js";
import { requireAgentDomainRollout } from "../workload/domain/agent-domain-rollout.js";
import { errorMessage } from "@intentic/base/errors";
import { assistantsOf, reachableRoles } from "../roles/role-reach.js";

// The settings with why GPU work is paused while it is, kept apart from them (hosts/gpu/gpu-pause.ts).
const withPause = (settings: SandboxSettings, pausedFor: string | undefined) => ({ ...settings, gpu: { ...settings.gpu, ...opt("pausedFor", pausedFor) } });

// The settings as they are served: with that, what a question asked while the owner is away gets (the guardrails' answer),
// `whenAway` told a second time the way a phone or a tab from before it reads it, and the first name a role answers to
// where the one name of the whole sandbox stood (schemas/voice.ts `servedVoiceSetting`).
const served = (settings: SandboxSettings, pausedFor: string | undefined, awayRule: GuardrailRule, called: string | undefined): ServedSettings => {
    const shown = withAwayQuestions(withPause(settings, pausedFor), awayRule);
    return {
        ...shown,
        nightHours: nightHoursOf(shown.whenAway),
        voice: { ...shown.voice, ...(called === undefined ? {} : { wake: { word: called } }) },
    };
};

const servedNow = async (services: Services): Promise<ServedSettings> => {
    const [settings, pausedFor, away, roles] = await Promise.all([
        services.sandboxSettings.get(),
        services.gpuPause.reason(),
        services.guardrails.resolve("agents.nightQuestions"),
        services.roles.list(),
    ]);
    return served(settings, pausedFor, away.rule, namedRoles(roles)[0]?.wakeWord);
};

const storedAway = ({ questions: _served, ...away }: ServedWhenAway): WhenAway => away;
const storedVoice = ({ wake: _served, ...voice }: ServedSettings["voice"]): SandboxSettings["voice"] => voice;

// What a save asks to keep: `whenAway` and `voice` without what is only served in them, and what a copy that knows
// `nightHours` moved there ("I'm leaving", the switch), as `whenAway`.
const askedOf = (settings: SandboxSettings, { nightHours, whenAway, voice, ...sent }: Omit<Partial<ServedSettings>, "gpu">): Partial<SandboxSettings> => {
    const moved = nightHours === undefined ? undefined : whenAwayAsked(settings.whenAway, nightHours);
    return {
        ...sent,
        ...opt("whenAway", moved ?? (whenAway === undefined ? undefined : storedAway(whenAway))),
        ...opt("voice", voice === undefined ? undefined : storedVoice(voice)),
    };
};

// One save, of every setting or of some, answered the same: refused, recorded and acted on by what it changed.
const save = async (services: Services, { gpu, ...sent }: Partial<ServedSettings>) => {
    const asked = askedOf(await services.sandboxSettings.get(), sent);
    // A save that names `gpu` without the pause it stands on is the owner's resume (SandboxGpuRow.vue).
    const fields: Partial<SandboxSettings> = gpu === undefined ? asked : { ...asked, gpu: { shells: gpu.shells } };
    const { before, after } = await saveSettings(services, () => fields);
    const wasPausedFor = await services.gpuPause.reason();
    if (gpu !== undefined) {
        await services.gpuPause.set(gpu.pausedFor);
    }
    // Which keys changed, never what text they now hold (settings-diff.ts).
    noteAudit({ details: { changed: settingsDiff(withPause(before, wasPausedFor), withPause(after, gpu === undefined ? wasPausedFor : gpu.pausedFor)) } });
    return { ok: true } as const;
};

// `get` applies defaults where the file names nothing, `set` takes every setting and `patch` the ones it is sent. `savings` reads whichever backend's ledger
// is currently compressing: the setting picking the cleaner also picks the ledger read here.
export const createSettingsRoutes = (services: Services) => {
    const i = implement(settingsContract).$context<OrpcContext>();
    // Opened on first use, not here: most of these routes never touch it, and a route under test may carry no config.
    let gettingStarted: MemberGettingStarted | undefined;
    const memberGettingStarted = (): MemberGettingStarted =>
        (gettingStarted ??= fileMemberGettingStarted(join(services.config.historyRoot, memberGettingStartedDocument.path)));
    return {
        agentDomain: i.agentDomain.handler(() => services.agentDomainPolicy.get()),
        setAgentDomain: i.setAgentDomain.handler(async ({ input, context }) => {
            // A person's bearer only (the owner or Full access): panel/agent/control tokens and unauthenticated loopback
            // never change the boundary.
            if (services.auth === undefined) {
                throw new ORPCError("FORBIDDEN", { message: "Only someone signed in with Full access may change the agent execution domain." });
            }
            await requireMaintainer(services, context.headers, "Only someone signed in with Full access may change the agent execution domain.");
            try { requireAgentDomainRollout(input); } catch (error) {
                throw new ORPCError("CONFLICT", { message: errorMessage(error) });
            }
            await services.agentDomainPolicy.set(input);
            return { ok: true } as const;
        }),
        ...createAiLiteracyRoutes(services),
        get: i.get.handler(() => servedNow(services)),
        // What the guardrails can answer for one by one: the enabled extensions' own declarations (capabilities/broker/outward-actions.ts).
        outwardActions: i.outwardActions.handler(async () => ({ actions: [...(await services.outwardActions()).offered] })),
        // The jobs a setup can be chosen for: the sandbox's own, each installed extension's, and each automation's that starts
        // a new agent (capabilities/extension-inventory/declared-roles.ts), each with the setup the owner's placements put it on now. Beside
        // them the roles this reader may see, as `roles.list` shows them (roles/role-reach.ts).
        modelRoles: i.modelRoles.handler(async ({ context }) => {
            const [settings, jobs, cards] = await Promise.all([
                services.sandboxSettings.get(),
                servedModelRoles(services),
                reachableRoles(services, context.actor.reach.areas, assistantsOf(context.actor.reach)),
            ]);
            return { roles: withPlacements(settings, jobs), worn: wornRoles(settings, cards, jobs) };
        }),
        ...createOwnJobRoutes(services),
        set: i.set.handler(({ input }) => save(services, input)),
        patch: i.patch.handler(({ input }) => save(services, present(input))),
        // Take-if-empty, never overwrite: this is called by every browser that opens the workspace, and the second one
        // must not move the first one's chores onto its own clock. An owner changing their mind goes through `set`.
        adoptTimezone: i.adoptTimezone.handler(async ({ input }) => {
            const { before } = await services.sandboxSettings.patch(({ timezone }) => (timezone === "" ? { timezone: input.timezone } : {}));
            if (before.timezone !== "") {
                return { timezone: before.timezone, adopted: false };
            }
            services.logger.info({ timezone: input.timezone }, "sandbox timezone adopted from a browser");
            return { timezone: input.timezone, adopted: true };
        }),
        ...createAudienceRoutes(services),
        ...createCommitIdentityRoutes(services),
        // The caller's own choices about the getting-started checklist, by the address they signed in with.
        gettingStarted: i.gettingStarted.handler(({ context }) => memberGettingStarted().get(memberOf(context))),
        setGettingStarted: i.setGettingStarted.handler(({ input, context }) => memberGettingStarted().set(memberOf(context), input)),
        savings: i.savings.handler(async ({ input }) => {
            const [inputSavings, experiments] = await Promise.all([
                readInputSavings(services.config.historyRoot, input),
                readTurnExperiments(services.usage, input),
            ]);
            return { input: inputSavings, ...experiments };
        }),
        // Both are read from the installed CLI for its default model, Intentic's cut from Claude's; the workspace root only
        // says where to spawn that probe, nothing is read from it. Handed over as the copy a person reads and forks, so
        // without the lines the CLI renders for its own run (forkablePrompt).
        builtinPrompt: i.builtinPrompt.handler(async ({ input }) =>
            forkablePrompt(
                await (input.base === "intentic" ? intenticSystemPrompt(services.workspace.root) : presetSystemPrompt(services.workspace.root)),
            ),
        ),
        // When each rule last fired, so the settings list can show a rule that's gone quiet as quiet rather than merely
        // present.
        firings: i.firings.handler(() => services.ruleFirings.get()),
        // Read off the repositories every time rather than cached: the declaration is a tracked file that a commit, a
        // pull or an agent can change between two openings of this screen.
        repoChecks: i.repoChecks.handler(async () => {
            const [declarations, settings, firings] = await Promise.all([
                declaredRepoChecks(services.workspace.root),
                services.sandboxSettings.get(),
                services.ruleFirings.get(),
            ]);
            const earlier = await earlierDeclarations(services.workspace.root, declarations, settings.adoptedChecks, Date.now());
            return { repos: summariesOf(declarations, settings.adoptedChecks, firings, earlier) };
        }),
/* ADOPTION: the owner's answer to what a repository asks for, recorded against the fingerprint of what it asks for NOW. */
        adoptRepoChecks: i.adoptRepoChecks.handler(async ({ input }) => {
            const declaration = input.on ? await readRepoDeclaration(services.workspace.root, input.repo) : undefined;
            if (input.on && (declaration === undefined || declaration.checks.length === 0)) {
                throw new ORPCError("NOT_FOUND", { message: `${input.repo} does not declare any checks to switch on.` });
            }
            await services.sandboxSettings.patch(({ adoptedChecks }) => {
                const { [input.repo]: _before, ...others } = adoptedChecks;
                return { adoptedChecks: declaration === undefined ? others : { ...others, [input.repo]: declaration.fingerprint } };
            });
            services.logger.info({ repo: input.repo, on: input.on }, "repo checks: adoption changed");
            return { ok: true } as const;
        }),
    };
};
