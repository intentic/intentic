import type { CapabilityStatus, CliConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { envSuffix } from "@intentic/sandbox-contract/policy/capability-env";
import { extensionRuntimeAbsent, RUNTIME_ABSENT_DETAIL } from "../extension-inventory/extension-readiness.js";
import { listenerStatus } from "../status/listener-status.js";
import { loadedSkillFile, removeLoadedSkill, skillWriterOf, stampSkill, writeLoadedSkill } from "../../store/loaded-skills.js";
import { terminalExec } from "../../terminal/terminal-run.js";
import { capabilityJobSession } from "../../terminal/terminal-session.js";
import type { CapabilityCtx, CapabilityHandler } from "../capability.js";
import {
    contributedSkill,
    contributionKey,
    contributionRegistry,
    contributionSecretField,
    contributionSecretFields,
    hostOf,
    type ResolvedContribution,
    validateContributionConfig,
} from "../contributions.js";
import { connectorLog, CORE_CONNECTOR_HOOKS } from "../cli/connector-hooks.js";
import { gitAccessWired, gitHostOf } from "../cli/git-access.js";
import { npmAuthWired } from "../cli/npm-access.js";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import { brokerOf, brokerRoutes } from "../broker/broker-routes.js";

// CLI-tool integration: provider data (entry, fields, env, skill, fragment) lives in an installed extension's manifest;
// this handler is generic plumbing over it. `apply` templates the connector's skill per instance ($VAR to $VAR_<ID>)
// and runs its optional core hook. The credential is injected into the agent's env each turn, never written to a file.

// A card whose status its listener reports (`status: { from: "listener" }`, the WhatsApp card's linked phone): whether it
// ever linked is known to the gateway alone, read from its snapshot; the default is pending, not active. A silent gateway
// covers both a fresh add and one that has stopped: neither is a paired device. Replaced (2026-11-26) a WhatsApp-only
// branch here; the card declares where its code is typed (`pairingSteps`).
const listenerCardStatus = (
    provider: string,
    id: string,
    card: { readonly name: string; readonly pairingSteps?: string | undefined },
): CapabilityStatus => {
    const status = listenerStatus(provider, Date.now());
    if (status === undefined) {
        return { state: "pending", detail: `starting the ${card.name} connection…`, settling: true };
    }
    const pairing = status.pairing?.[id];
    if (pairing === undefined) {
        // No ceremony entry means either already paired or never started; the ready connections tell them apart.
        return status.connections.some((connection) => connection.capabilityId === id && connection.gateway === "ready")
            ? { state: "active" }
            : { state: "pending", detail: `reconnecting to ${card.name}…`, settling: true };
    }
    if (pairing.state === "failed") {
        // The service's refusal reaches the owner verbatim; the retry behind it stays silent.
        return { state: "pending", detail: `${card.name} refused it: ${pairing.detail ?? "unknown error"}` };
    }
    if (pairing.state === "code" && pairing.code !== undefined) {
        return { state: "pending", detail: `Type this code ${card.pairingSteps ?? `where ${card.name} asks for it`}.`, code: pairing.code, settling: true };
    }
    return { state: "pending", detail: `waiting for ${card.name} to issue a pairing code…`, settling: true };
};

// What every brokered card's skill says first, generated from its declaration so no connector has to remember it: which
// variable stands in for which service, and that the service's own address is the one place not to send a request.
const gatewayNote = (spec: CapabilityContribution, config: Readonly<Record<string, string>>, suffix: string): string | undefined => {
    const broker = brokerOf(spec);
    if (broker === undefined) {
        return undefined;
    }
    const routes = brokerRoutes(broker, config).flatMap((route) =>
        route.env === undefined
            ? []
            : [
                  `- \`$${route.env}_${suffix}\` stands in for ${route.upstream.origin}${route.upstream.pathname === "/" ? "" : route.upstream.pathname}`,
              ],
    );
    const git = brokerRoutes(broker, config).some((route) => route.git);
    return [
        "## Where requests go",
        "",
        "This card's credential is held by the sandbox's credential gateway, not by your shell: its token variables hold a placeholder that authenticates nothing on its own. Send every request to the variables below, never to the service's own address; the gateway attaches the credential and checks the owner's rules on the way.",
        ...(routes.length > 0 ? ["", ...routes] : []),
        ...(git ? ["", "Git remotes on this service need nothing: your git is pointed at the gateway for them already."] : []),
        "",
        "A refusal from the gateway is JSON with a `message` saying why (a rule, a person who declined, a host the owner did not allow).",
        "",
    ].join("\n");
};

// After the skill's frontmatter, so the skill loader still reads its name and description first.
const withGatewayNote = (skill: string, spec: CapabilityContribution, config: Readonly<Record<string, string>>, suffix: string): string => {
    const note = gatewayNote(spec, config, suffix);
    if (note === undefined) {
        return skill;
    }
    const frontmatter = /^---\n[\s\S]*?\n---\n/.exec(skill);
    return frontmatter === null ? `${note}\n${skill}` : `${frontmatter[0]}\n${note}${skill.slice(frontmatter[0].length)}`;
};

// The skill one card teaches its tool with, as this build says it: the connector's own text, its variables named for the
// instance, under the gateway's note. Undefined where the extension's skill file cannot be read.
const renderCliSkill = async (connector: ResolvedContribution, id: string, config: CliConfig): Promise<string | undefined> => {
    const { spec } = connector;
    const suffix = envSuffix(id);
    // A broker's route variables are suffixed like the connector's own `env`, so they are rewritten with them.
    const routeVars = (brokerOf(spec)?.routes ?? []).flatMap((route) => (route.env === undefined ? [] : [route.env]));
    const keys = new Set(spec.kind === "cli" ? [...Object.keys(spec.env), ...routeVars] : []);
    // No `${tools}` slot for cli: a connector's cheatsheet is only about its own tool.
    const source = await contributedSkill(connector, id, "");
    // Each variable read whole and once, so a name that begins another ($X_KEY in $X_KEY_SECRET) never rewrites it.
    const named = source?.replaceAll(/\$([A-Za-z_]\w*)/g, (variable, key: string) => (keys.has(key) ? `${variable}_${suffix}` : variable));
    return named === undefined ? undefined : withGatewayNote(named, spec, config, suffix);
};

/**
 * (2026-12-28) Writes again each connected card's skill that this build says differently: only a save of the card wrote
 * it until then, so a card connected before a release went on teaching the agent what it had said on the day it was
 * connected. A skill that is missing, not stamped as this writer's, or whose extension cannot be read is left alone.
 * Answers the cards whose skill it wrote; one that fails is logged and the rest go on.
 */
export const refreshCliSkills = async (ctx: CapabilityCtx): Promise<string[]> => {
    const registry = await contributionRegistry(hostOf(ctx));
    const written: string[] = [];
    for (const card of await ctx.capabilities.list()) {
        if (card.kind !== "cli") {
            continue;
        }
        const connector = registry.get(contributionKey("cli", card.config.provider));
        if (connector === undefined) {
            continue;
        }
        try {
            const standing = await ctx.files.read(loadedSkillFile(ctx.workspace.root, card.id));
            const skill = standing !== undefined && skillWriterOf(standing) === "cli" ? await renderCliSkill(connector, card.id, card.config) : undefined;
            if (skill !== undefined && stampSkill(skill, "cli") !== standing) {
                await writeLoadedSkill(ctx.files, ctx.workspace.root, card.id, skill, "cli");
                written.push(card.id);
            }
        } catch (error) {
            ctx.logger.warn({ err: error, capabilityId: card.id }, "a connected card's skill could not be brought up to this version");
        }
    }
    return written;
};

export const cliHandler: CapabilityHandler = {
    removal: () => "its environment variables leave the agent's shell and the skill file teaching this tool is deleted",
    secret: (config, connectors) => {
        const spec = connectors.get(contributionKey("cli", (config as CliConfig).provider))?.spec;
        return spec === undefined ? undefined : contributionSecretField(spec);
    },
    // Every declared secret is withheld, not just the rotatable one (a two-token connector like Slack has two). Which
    // fields are secret is the connector's data, so an unresolvable connector withholds everything but `provider`.
    echo: (config, connectors) => {
        const cli = config as CliConfig;
        const spec = connectors.get(contributionKey("cli", cli.provider))?.spec;
        if (spec === undefined) {
            return { provider: cli.provider, hasSecret: false };
        }
        const secretKeys = contributionSecretFields(spec);
        const rotatable = contributionSecretField(spec);
        const echo: Record<string, string | number | boolean> = {};
        for (const [key, value] of Object.entries(cli)) {
            if (!secretKeys.has(key)) {
                echo[key] = value;
            }
        }
        return { ...echo, hasSecret: rotatable !== undefined && cli[rotatable] !== undefined && cli[rotatable] !== "" };
    },
    // Every connector artifact keys off the id (skill frontmatter, $VAR_<ID> suffixes, the env); rename re-applies to
    // rewrite them all, then drops the stale skill dir the re-apply wouldn't otherwise touch.
    rename: { carry: async (ctx, from) => removeLoadedSkill(ctx.files, ctx.workspace.root, from) },
    async *apply(ctx, id, config) {
        const cliConfig = config as CliConfig;
        const { provider } = cliConfig;
        const connector = (await contributionRegistry(hostOf(ctx))).get(contributionKey("cli", provider));
        if (connector === undefined) {
            throw new Error(`no connector for provider "${provider}": install the extension that declares it`);
        }
        const invalid = validateContributionConfig(connector.spec, cliConfig);
        if (invalid !== undefined) {
            throw new Error(invalid);
        }
        const skill = await renderCliSkill(connector, id, cliConfig);
        if (skill === undefined) {
            // Unreadable for two reasons: a rotted checkout (reinstall fixes it), or an absent extension tree.
            if (await extensionRuntimeAbsent(connector.extension)) {
                throw new Error(`${provider} is ${RUNTIME_ABSENT_DETAIL}`);
            }
            throw new Error(`the extension declaring "${provider}" has no readable skill file: reinstall it`);
        }
        await writeLoadedSkill(ctx.files, ctx.workspace.root, id, skill, "cli");
        // Hook runs visibly in the job session only when it shells out; its return value is a non-fatal warning.
        const hook = CORE_CONNECTOR_HOOKS[provider];
        const session = capabilityJobSession(id);
        if (hook !== undefined && hook.silent !== true && ctx.terminalRun.visible) {
            yield { kind: "terminal", session };
        }
        const warning = await hook?.apply(cliConfig, terminalExec(ctx.terminalRun, session, ctx.workspace.root), ctx.sshKeys, connectorLog(ctx.logger));
        yield { kind: "log", message: `Connected ${provider}. The agent can use it next turn via its skill + the credential in its env.` };
        if (warning !== undefined) {
            yield { kind: "log", message: warning };
        }
    },
    status: async (ctx, id, config) => {
        if ((await ctx.files.read(loadedSkillFile(ctx.workspace.root, id))) === undefined) {
            return { state: "inactive" };
        }
        // Git access lives in container HOME, wiped by a recreate; pending here means the restore couldn't heal it.
        const cliConfig = config as CliConfig;
        // RUNTIME_ABSENT_DETAIL avoids "rebuild": the runtime can be absent with nothing to rebuild.
        const connector = (await contributionRegistry(hostOf(ctx))).get(contributionKey("cli", cliConfig.provider));
        if (connector !== undefined && (await extensionRuntimeAbsent(connector.extension))) {
            return { state: "pending", detail: RUNTIME_ABSENT_DETAIL };
        }
        if (
            cliConfig["git"] === "on" &&
            CORE_CONNECTOR_HOOKS[cliConfig.provider] !== undefined &&
            !(await gitAccessWired(gitHostOf(cliConfig), ctx.sshKeys))
        ) {
            return { state: "pending", detail: "git access needs a re-add" };
        }
        // npm's ~/.npmrc line is container-local too; missing here means the boot restore couldn't rewrite it.
        if (cliConfig.provider === "npm" && !(await npmAuthWired())) {
            return { state: "pending", detail: "npm auth needs a re-add" };
        }
        // A card whose settings anyone could type (a phone number) works only once its gateway says it linked.
        const spec = connector?.spec;
        if (spec?.kind === "cli" && spec.status?.from === "listener") {
            return listenerCardStatus(spec.id, id, { name: spec.catalog.name, pairingSteps: spec.status.pairingSteps });
        }
        return { state: "active" };
    },
    remove: async (ctx, id, config) => {
        await CORE_CONNECTOR_HOOKS[(config as CliConfig).provider]?.remove(
            config as CliConfig,
            terminalExec(ctx.terminalRun, capabilityJobSession(id), ctx.workspace.root),
            ctx.sshKeys,
            connectorLog(ctx.logger),
        );
        await removeLoadedSkill(ctx.files, ctx.workspace.root, id);
    },
};
