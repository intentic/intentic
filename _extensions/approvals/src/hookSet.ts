import { type HookModule, type HookPlugin, type HookRequest, hookSaid, MCP_SERVER_EVENT, type SettingsHook } from "@intentic/sandbox-contract/schemas/approvals";
import { activeLocale } from "@intentic/extension-ui/i18n";
import { t } from "./i18n.js";

/* A hook set's plugins in plain words: what a plugin's hooks module does, read off the events it hooks and the methods
 * it calls (Claude Code's own `plugin validate`, run by the daemon), so the owner approves powers rather than method
 * names. The raw lists stay on the card beneath the sentence. */

// What saying yes lets run, counted the way the title reads it: each hook (a module is one), plus each plugin and
// marketplace the settings bring in, which are in the set without a hook of their own.
const hookSetSize = (request: HookRequest): number =>
    request.hooks.length + (request.plugins ?? []).filter((plugin) => plugin.from === `settings`).length + (request.marketplaces?.length ?? 0);

// What is in the set, which its words name: hooks, a project's MCP servers, or both.
type Holds = `hooks` | `servers` | `both`;
const holds = (request: HookRequest): Holds => {
    const servers = request.hooks.filter((hook) => hook.event === MCP_SERVER_EVENT).length;
    return servers === 0 ? `hooks` : servers === hookSetSize(request) ? `servers` : `both`;
};

const KINDS: Readonly<Record<Holds, () => string>> = {
    hooks: () => t(`approvalsView.hooks`),
    servers: () => t(`approvalsView.servers`),
    both: () => t(`approvalsView.hooksAndServers`),
};
const NAMES: Readonly<Record<Holds, (count: number) => string>> = {
    hooks: (count) => t(`approvalsView.hookSetTitle`, { count }, count),
    servers: (count) => t(`approvalsView.serverSetTitle`, { count }, count),
    both: (count) => t(`approvalsView.hooksAndServersSetTitle`, { count }, count),
};
const ASKS: Readonly<Record<Holds, (count: number) => string>> = {
    hooks: (count) => t(`asks.hooksTitle`, { count }, count),
    servers: (count) => t(`asks.serversTitle`, { count }, count),
    both: (count) => t(`asks.hooksAndServersTitle`, { count }, count),
};
const NOTES: Readonly<Record<Holds, (count: number) => string>> = {
    hooks: () => t(`asks.hooksNote`),
    servers: (count) => t(`asks.serversNote`, { count }, count),
    both: () => t(`asks.hooksAndServersNote`),
};

// The set's kind, its name in a list, the question its card asks, and what holds until that is answered.
export const hookSetKind = (request: HookRequest): string => KINDS[holds(request)]();
export const hookSetName = (request: HookRequest): string => NAMES[holds(request)](hookSetSize(request));
export const hookSetAsk = (request: HookRequest): string => ASKS[holds(request)](hookSetSize(request));
export const hookSetNote = (request: HookRequest): string => NOTES[holds(request)](hookSetSize(request));

// One row of the set as a line of plain text.
export const hookLine = (hook: SettingsHook): string =>
    hook.event === MCP_SERVER_EVENT ? hookSaid(hook) : [hook.event, hook.matcher, hook.run].filter((part) => part !== undefined && part !== ``).join(`  `);

// Each power in the order the sentence names them, with what in the module's lists shows it.
const POWERS: readonly { readonly label: () => string; readonly shown: (hooks: readonly string[], calls: readonly string[]) => boolean }[] = [
    { label: () => t(`hookSetBody.powers.startsPrograms`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.process.`)) },
    { label: () => t(`hookSetBody.powers.networkRequests`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.http.`) || call.startsWith(`$.net.`)) },
    { label: () => t(`hookSetBody.powers.readsEnvironment`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.env.`)) },
    { label: () => t(`hookSetBody.powers.changesFiles`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.fs.`) && /write|remove|delete|mkdir|move|rename|append|copy/iu.test(call)) },
    { label: () => t(`hookSetBody.powers.readsFiles`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.fs.`) && !/write|remove|delete|mkdir|move|rename|append|copy/iu.test(call)) },
    { label: () => t(`hookSetBody.powers.decidesToolCalls`), shown: (hooks) => hooks.some((hook) => /^(?:tool\.(?:call|check|permission)|classic\.PreToolUse)\b/u.test(hook)) },
    { label: () => t(`hookSetBody.powers.rewritesSystemPrompt`), shown: (hooks) => hooks.some((hook) => hook.startsWith(`prompt.compose`)) },
    { label: () => t(`hookSetBody.powers.changesMessages`), shown: (hooks) => hooks.some((hook) => hook.startsWith(`prompt.submit`)) },
    { label: () => t(`hookSetBody.powers.callsTools`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.tool.`)) },
    { label: () => t(`hookSetBody.powers.startsSubagents`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.agent.`)) },
    { label: () => t(`hookSetBody.powers.asksModel`), shown: (_, calls) => calls.some((call) => call.startsWith(`$.model.`)) },
];

// The one sentence the card leads a module with.
export const moduleSentence = (module: HookModule): string => {
    if (module.unreadable !== undefined) {
        return t(`hookSetBody.runsCodeUnreadable`, { reason: module.unreadable });
    }
    const powers = POWERS.filter((power) => power.shown(module.hooks, module.calls)).map((power) => power.label());
    return powers.length === 0 ? t(`hookSetBody.runsCode`) : t(`hookSetBody.runsCodeDoing`, { powers: powers.join(`, `) });
};

// Where a plugin came from, as its line on the card names it.
export const pluginOrigin = (plugin: HookPlugin): string => {
    const where = plugin.source === `user` ? t(`hookSetBody.fromUserSettings`) : t(`hookSetBody.fromProjectSettings`);
    switch (plugin.from) {
        case `settings`:
            return t(`hookSetBody.enabledIn`, { where });
        case `skills`:
            return t(`hookSetBody.fromSkills`);
        case `extension`:
            return t(`hookSetBody.fromExtension`);
        case `role`:
            return t(`hookSetBody.fromRole`);
        case `plugin`:
            return t(`hookSetBody.fromPlugin`);
    }
};

// Tools named one by one ("Edit|Write"), which read as words; anything else is a pattern and is shown as one.
const NAMED_TOOLS = /^\w+(?:\|\w+)*$/u;

// When a hook runs, as a reader would say it, off Claude Code's own event name and matcher. An event this does not know keeps
// its name; the exact pair is on hover either way.
export const hookMoment = ({ event, matcher }: SettingsHook): string => {
    if (event === MCP_SERVER_EVENT) {
        return t(`hookSetBody.moment.server`, { name: matcher ?? `*` });
    }
    if (event === `PreToolUse` || event === `PostToolUse`) {
        const before = event === `PreToolUse`;
        if (matcher === undefined || matcher === `` || matcher === `*`) {
            return before ? t(`hookSetBody.moment.beforeEvery`) : t(`hookSetBody.moment.afterEvery`);
        }
        const tools = NAMED_TOOLS.test(matcher) ? new Intl.ListFormat(activeLocale.value, { type: `disjunction` }).format(matcher.split(`|`)) : matcher;
        return before ? t(`hookSetBody.moment.before`, { tools }) : t(`hookSetBody.moment.after`, { tools });
    }
    const words: Readonly<Record<string, () => string>> = {
        UserPromptSubmit: () => t(`hookSetBody.moment.prompt`),
        SessionStart: () => t(`hookSetBody.moment.sessionStart`),
        SessionEnd: () => t(`hookSetBody.moment.sessionEnd`),
        Stop: () => t(`hookSetBody.moment.stop`),
        SubagentStop: () => t(`hookSetBody.moment.subagentStop`),
        PreCompact: () => t(`hookSetBody.moment.compact`),
        Notification: () => t(`hookSetBody.moment.notification`),
    };
    const said = Object.hasOwn(words, event) ? words[event]!() : event;
    return matcher === undefined || matcher === `` || matcher === `*` ? said : `${said} (${matcher})`;
};
