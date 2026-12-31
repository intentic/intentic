import { access } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { AcpAgentConfig, Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { endpointIdOf, PI_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    type AgentAdapter,
    attemptProbe,
    healthReady,
    healthUnavailable,
    healthUnknown,
    type TurnContext,
    type TurnRefusal,
} from "../../agent/providers/adapter.js";
import type { ContainerCredential } from "../../agent/providers/agent-request.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { roleSkillsRoot } from "../../roles/role-kit.js";
import { skillFolderNames } from "../../skill-file.js";
import { loadedSkillsRoot } from "../../store/loaded-skills.js";
import { requireRootAgentExecution } from "../../workload/agent-execution.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import { profileSettings } from "../../agent/run/decide/harness-profile.js";
import type { PiEndpointLaunch } from "./pi-agent.js";
import { PI_HELD } from "./pi-held.js";
import { PI_MISSING, piLoadsSkills, type PiEndpointDeps, planPiEndpoint } from "./pi-endpoint-plan.js";

// The Pi row: the reserved `pi` agent-kind capability, served over Pi's own RPC protocol, and the loop an
// `endpoint/<id>` turn runs on when its profile or its owner picks Pi (agent-catalog.ts ENDPOINT_LOOPS), talking to the
// endpoint itself (pi-endpoint-plan.ts). A plain adapter rather than a provider module (the ACP reason): Pi is an
// installed capability, so everything past serving a turn is the capability system's business.

// What the Pi adapter reads: the installed manifest its capability lives in, the loop that spawns it, and for an endpoint
// turn the endpoint's card, its catalog and the image's Pi.
export type PiAdapterDeps = DoorToolsDeps & PiEndpointDeps & Pick<Services, "capabilities" | "piAgent" | "probePiAgent" | "workspace">;

// What a turn's Pi runs as: the card's own command and sign-in, or for an endpoint turn the endpoint's model.
type PiLoop = { readonly ok: true; readonly config: AcpAgentConfig; readonly endpoint?: PiEndpointLaunch } | TurnRefusal;

const piLoopOf = async (services: PiAdapterDeps, input: RoutedAgentTurn, context: TurnContext, granted: readonly Capability[]): Promise<PiLoop> => {
    const endpoint = endpointIdOf(input.agent);
    if (endpoint !== undefined) {
        return planPiEndpoint(services, endpoint, input, context, granted);
    }
    const capability = granted.find((entry) => entry.kind === "agent" && entry.id === PI_PROVIDER);
    return capability === undefined || capability.kind !== "agent"
        ? { ok: false, message: "Pi is not installed, add the Pi Agent capability first." }
        : { ok: true, config: capability.config };
};

// The skills a Pi turn loads (`--skill`, with Pi's own discovery off): the workspace's loaded skills and the image's own
// less those the role or a credential gate denies (TurnPolicy.disallowedTools names them `Skill(<name>)`, as the
// Claude Code loop is told), a workspace skill standing in for a built-in of its name, and the worn role's own kit.
// Listed off the conversation's tree as the daemon sees it, named as Pi sees it, so an isolated turn loads its
// worktree's copies (AgentCapabilities.skillDiscovery: every origin).
export const piSkillsOf = async (context: Pick<TurnContext, "localCwd" | "effectiveCwd" | "base" | "role">, builtInRoot: string): Promise<string[]> => {
    const denied = new Set(context.base.policy.disallowedTools ?? []);
    const names = (await skillFolderNames(loadedSkillsRoot(context.localCwd))).filter((name) => !denied.has(`Skill(${name})`));
    const baked = builtInRoot === "" ? [] : await skillFolderNames(builtInRoot);
    const builtIn = baked.filter((name) => !denied.has(`Skill(${name})`) && !names.includes(name));
    const loaded = [...names.map((name) => join(loadedSkillsRoot(context.effectiveCwd), name)), ...builtIn.map((name) => join(builtInRoot, name))];
    const role = context.role?.role?.id;
    const kit =
        role === undefined || (await skillFolderNames(roleSkillsRoot(context.localCwd, role))).length === 0
            ? []
            : [roleSkillsRoot(context.effectiveCwd, role)];
    return [...loaded, ...kit];
};

// Spawned and driven over Pi's own RPC; harness doesn't apply (Pi is its own loop). Unlike the ACP floor it takes
// steering (real mid-turn injection) and effort (set_thinking_level), and the turn's MCP servers ride a fresh lease each
// turn, since each turn is a fresh process: a Pi too old for built-in MCP says so in the turn (pi-agent.ts). What the
// Claude Code loop's hooks answer at an edit and at its end (harness-hooks.ts) the daemon's Pi extension reaches through
// the turn's hook socket, which stands in front of every tool (pi-hooks.ts), with the secrets every result is masked
// against and every shell line resolves.
export const planPiTurn = doorServed<PiAdapterDeps, ContainerCredential>(async (services, input, context, granted) => {
    const loop = await piLoopOf(services, input, context, granted);
    if (!loop.ok) {
        return loop;
    }
    // An endpoint turn on a profile that cuts the skill index is told it instead (pi-endpoint-plan.ts).
    const skills = loop.endpoint !== undefined && !piLoadsSkills(context) ? [] : await piSkillsOf(context, services.config.builtInSkillsDir);
    const options = { skills, outputRepair: profileSettings(context.harnessProfile).outputRepair, ...opt("endpoint", loop.endpoint) };
    return {
        ok: true,
        loop: (request) => services.piAgent(loop.config, request, options),
        request: { ...context.base, credential: { kind: "container" } },
        mounts: { onDemand: true },
    };
});

export const PI_ADAPTER: AgentAdapter<"pi", PiAdapterDeps> = {
    runtime: "pi",
    preflight: planPiTurn,
    held: PI_HELD,
    // The same RPC/auth availability as the capability card; an installed binary alone cannot serve a turn.
    health: async (services) => {
        const installed = await attemptProbe(() => services.capabilities.list());
        if (installed === undefined) {
            return healthUnknown();
        }
        const capability = installed.find((entry) => entry.kind === "agent" && entry.id === PI_PROVIDER);
        if (capability === undefined || capability.kind !== "agent") {
            return healthUnavailable("Add the Pi Agent capability to run Pi here.");
        }
        const status = await attemptProbe(() => services.probePiAgent(capability.config, services.workspace.root));
        return status === undefined
            ? healthUnknown()
            : status.state === "active"
              ? healthReady()
              : healthUnavailable(status.detail ?? "Sign in to Pi to run it here.");
    },
    // An endpoint on Pi needs the image's Pi (or the card's) at the daemon's floor, not a Pi sign-in.
    hostHealth: async (services, provider) => {
        if (endpointIdOf(provider) === undefined) {
            return PI_ADAPTER.health(services);
        }
        const installed = await attemptProbe(() => services.capabilities.list());
        if (installed === undefined) {
            return healthUnknown();
        }
        return (await services.piVersion(installed)) === undefined ? healthUnavailable(PI_MISSING) : healthReady();
    },
    // A Pi session is a JSONL file (the id on the wire is its path); resume-ability is whether the file still exists,
    // asked of the filesystem since there's no process between turns to ask. Only a missing file is a lost session.
    holdsSession: async (_services, sessionId, execution) => {
        // A path in a domain is not the daemon's filesystem view.
        requireRootAgentExecution(execution, "Pi's filesystem session probe");
        return (await access(sessionId).then(() => true, undefinedIfMissing)) ?? false;
    },
};
