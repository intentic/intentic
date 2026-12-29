import { createHash } from "node:crypto";
import { type ParsedScript, parseUserScript, SOURCE_LIMIT, triedWords, trySources } from "@intentic/browser/user-scripts";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { about } from "./activity.js";
import type { HeldScript, Look, ScriptLine, YesAnswer } from "./app.js";
import { Refused } from "./consent.js";
import { notAllowed, readOnly, switchedOn } from "./sandbox-consent.js";
import type { SandboxDesk } from "./sandbox-tools.js";
import { shownSite } from "./site.js";
import { addressed, looking, tabNamed } from "./tools.js";

// THE SCRIPTS A SANDBOX'S AGENT WRITES for the person's own browser, as it does through the extension (_devices/webext,
// background/tools/scripts.ts): tried on a page, and installed only by the person's own click in the browser, with its code,
// its sites and what it may reach in front of them. The app keeps the installed ones and runs them (src/browser/scripts.rs).
//
// WHAT IS NOT THE EXTENSION'S. There Chrome gives each script's world a content security policy, which holds it to its own
// sites and the hosts its @connect names. Neither engine here has one to give: WebView2's worlds go by the page's, and
// WebKitGTK's by none. So a script here can reach whatever it likes, which every answer about one says, as the person's own
// question does; and there is no update without asking, since the hosts a script keeps to are what made that safe.

const REACH = `This browser cannot hold a script to the hosts its @connect names, as the extension does: once it runs, it can send what it sees anywhere.`;
const EARLY = `@run-at document-start runs as early as this browser can, which may be after the page's own first script.`;

// How long the script may run before it is reported as still running, and how long a yes to trying them on a site holds.
const TRY_RUN_MS = 10_000;
const TRY_SETTLE_LIMIT_S = 10;
const TRY_HOLD_MINUTES = 15;

const short = (hash: string): string => hash.slice(0, 12);
const sitesOf = (sites: readonly string[]): string => sites.map((site) => shownSite(matched(site))).join(`, `);

// The header's sites are match patterns, `https://github.com/*`; a site here is an origin.
const matched = (pattern: string): string => pattern.replace(/\/\*$/, ``);

const parsedOrRefused = (source: string): ParsedScript => {
    const parsed = parseUserScript(source);
    if (!parsed.ok) {
        throw new Refused(parsed.message);
    }
    about({ what: parsed.script.name });
    return parsed.script;
};

// A script may run only where its agent may click and type: every site it names allowed, to read and act.
const assertSitesAllowed = (look: Look, script: ParsedScript): void => {
    const lost = script.sites.map(matched).find((site) => look.sites[site] !== `act`);
    if (lost !== undefined) {
        throw new Refused(
            `A script runs only on sites you may click and type on. ${look.sites[lost] === `read` ? readOnly(lost) : notAllowed(lost)}`,
        );
    }
};

const notesOn = (script: ParsedScript): string =>
    `\n\nNote: ${[REACH, ...(script.runAt === `document_start` ? [EARLY] : []), ...script.warnings].join(` `)}`;

const stoppedWords = ({ stopped }: HeldScript): string => {
    switch (stopped?.why) {
        case undefined:
            return `running`;
        case `person`:
            return `stopped: Turned off`;
        case `agent`:
            return `stopped: Turned off by its agent`;
        case `paused`:
            return `stopped: Paused`;
        case `site`:
            return `stopped: ${shownSite(stopped?.site ?? ``)} is no longer allowed`;
        case `readOnly`:
            return `stopped: ${shownSite(stopped?.site ?? ``)} is read only`;
    }
};

const describeScripts = async (desk: SandboxDesk): Promise<string> => {
    const { scripts, waiting } = await desk.app.scripts(desk.sandbox);
    const lines = scripts
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((script) =>
            [
                `${script.mine ? `[${script.id}] ` : ``}${script.name}${script.version === `` ? `` : ` ${script.version}`} (${short(script.hash)})`,
                stoppedWords(script),
                sitesOf(script.sites),
                script.mine ? `yours` : `from ${script.by}`,
            ].join(` · `),
        );
    return [
        lines.length === 0 ? `No scripts are installed in this browser.` : `Scripts in this browser:\n${lines.map((line) => `  ${line}`).join(`\n`)}`,
        ...waiting.map(({ name, hash, update }) => `Waiting for the person: ${update ? `updating to` : `installing`} "${name}" (${short(hash)}).`),
    ].join(`\n`);
};

const own = async (desk: SandboxDesk, id: string): Promise<HeldScript> => {
    const script = (await desk.app.scripts(desk.sandbox)).scripts.find((held) => held.id === id);
    if (script === undefined) {
        throw new Refused(`There is no script "${id}" in this browser. \`scripts\` lists them.`);
    }
    about({ what: script.name });
    if (!script.mine) {
        throw new Refused(`"${script.name}" was installed from ${script.by}. Only it, or the person, can change it.`);
    }
    return script;
};

const answered = (answer: YesAnswer, script: ParsedScript, update: boolean): string => {
    switch (answer) {
        case `yes`:
            return `The person ${update ? `accepted the update to` : `installed`} "${script.name}". It runs on ${sitesOf(script.sites)} from the next page load there: reload a tab that is already open to see it. \`script_logs\` shows what it logs and every error it hits.`;
        case `no`:
            return `The person declined "${script.name}". Do not ask again with the same script: ask them what they would change.`;
        case `waiting`:
            return `"${script.name}" is waiting for the person in the Intentic app's browser on their computer, with its code, its sites and what it may reach. Tell them it is there, and stop: \`scripts\` lists it once they ${update ? `update` : `install`} it.`;
    }
};

const askFor = async (desk: SandboxDesk, source: string, from: string | undefined, replaces: HeldScript | undefined): Promise<string> => {
    const script = parsedOrRefused(source);
    assertSitesAllowed(await looking(desk), script);
    const hash = createHash(`sha256`).update(source).digest(`hex`);
    if (replaces === undefined) {
        const already = (await desk.app.scripts(desk.sandbox)).scripts.find((held) => held.mine && held.name === script.name);
        if (already !== undefined) {
            throw new Refused(`"${script.name}" is installed already, as ${already.id}. Change it with script_update { id: "${already.id}" }.`);
        }
    } else if (replaces.hash === hash) {
        return `"${script.name}" already runs exactly this code (${short(hash)}). Nothing changed.`;
    }
    const answer = await desk.app.askScript({
        sandbox: desk.sandbox,
        script: {
            name: script.name,
            version: script.version,
            description: script.description,
            matches: script.matches,
            excludes: script.excludeMatches,
            sites: script.sites.map(matched),
            connects: script.connects,
            runAt: script.runAt,
            source,
            hash,
            from,
        },
        ...(replaces === undefined ? {} : { replaces: replaces.id }),
    });
    return `${answered(answer, script, replaces !== undefined)}${notesOn(script)}`;
};

// The person's yes to trying scripts on one site: every time where the card has everything asked about, else once a while.
// Never asking is not one of the answers: a script tried can press and send anything on a site they are signed in to.
const triesAllowed = async (desk: SandboxDesk, look: Look, at: { readonly site: string; readonly url: string }): Promise<void> => {
    const always = desk.scopes().confirm === `always`;
    const last = desk.tries.get(at.site);
    if (!always && last !== undefined && Date.now() - last < TRY_HOLD_MINUTES * 60_000) {
        return;
    }
    await desk.consent.ask(look, {
        site: at.site,
        need: `act`,
        deed: { kind: `try`, ...(always ? {} : { text: String(TRY_HOLD_MINUTES) }) },
        about: at.url,
        everyTime: true,
    });
    desk.tries.set(at.site, Date.now());
};

const OutcomeSchema = z.object({
    parsed: z.boolean(),
    ok: z.boolean().optional(),
    pending: z.boolean().optional(),
    value: z.string().optional(),
    error: z.string().optional(),
    logs: z.array(z.object({ level: z.string(), text: z.string() })).catch([]),
});

const tryScript = async (desk: SandboxDesk, source: string, settleSeconds: number, id: number | undefined): Promise<string> => {
    const look = await looking(desk);
    const { tab, site } = addressed(tabNamed(desk, look, id));
    // The installed ones run where the person is signed in as they usually are, and nowhere else.
    if (tab.account != null) {
        throw new Refused(`That tab is signed in as “${tab.account}”, another account of the person's, where no script runs. Try it in a tab of your own.`);
    }
    if (look.sites[site] !== `act`) {
        throw new Refused(look.sites[site] === `read` ? readOnly(site) : notAllowed(site));
    }
    // A source with a header is held to what a header may say; a bare snippet has none.
    if (source.includes(`==UserScript==`)) {
        parsedOrRefused(source);
    }
    await triesAllowed(desk, look, { site, url: tab.url });
    const settleMs = Math.round(Math.min(Math.max(settleSeconds, 0), TRY_SETTLE_LIMIT_S) * 1000);
    const sources = trySources(source, TRY_RUN_MS, settleMs);
    const outcome = OutcomeSchema.safeParse(await desk.app.tryScript({ sandbox: desk.sandbox, tab: tab.id, on: site, sources })).data;
    if (outcome === undefined) {
        throw new Refused(`The page did not answer. It may have navigated while the script ran; open it again and retry.`);
    }
    return `${triedWords(outcome, tab.title == null || tab.title === `` ? tab.url : `"${tab.title}"`, TRY_RUN_MS)}\n\nNote: ${REACH}`;
};

const logLine = ({ at, level, page, text }: ScriptLine): string => {
    // zone-checked: a log line's clock time for the agent, which compares lines with each other rather than with a zone.
    const time = new Date(at).toISOString().slice(11, 19);
    return `${time} ${level.padEnd(5)} ${page === `` ? `` : `${page}  `}${text}`;
};

const scriptLogs = async (desk: SandboxDesk, id: string, clear: boolean): Promise<string> => {
    const script = await own(desk, id);
    const log = await desk.app.scriptLog({ sandbox: desk.sandbox, id, clear });
    return [
        `"${script.name}" (${short(script.hash)}) is ${stoppedWords(script)}.`,
        log.length === 0
            ? `It has logged nothing yet. Its errors land here, and anything it passes to intentic.log.`
            : `Newest first:\n${log.map(logLine).join(`\n`)}`,
        ...(clear ? [`(cleared)`] : []),
    ].join(`\n`);
};

const turnScript = async (desk: SandboxDesk, id: string, on: boolean): Promise<string> => {
    await looking(desk);
    if (on) {
        switchedOn(desk.scopes(), [`scripts`]);
    }
    const script = await own(desk, id);
    if (on && script.stopped?.why === `person`) {
        throw new Refused(`The person turned "${script.name}" off. Only they turn it back on, in the Intentic app's browser: ask them if it should run again.`);
    }
    await desk.app.turnScript({ sandbox: desk.sandbox, id, on });
    return on ? `Turned "${script.name}" on: it runs from the next page load.` : `Turned "${script.name}" off: it stops on the next page load.`;
};

const removeScript = async (desk: SandboxDesk, id: string): Promise<string> => {
    await looking(desk);
    const script = await own(desk, id);
    await desk.app.removeScript({ sandbox: desk.sandbox, id });
    return `Removed "${script.name}" from this browser. It stops on the next page load there.`;
};

const required = z.string().min(1);
const source = z
    .string()
    .min(1)
    .max(SOURCE_LIMIT)
    .describe("The script's whole text, `// ==UserScript==` header included, exactly as the file in your sandbox holds it.");
const filePath = z
    .string()
    .max(200)
    .optional()
    .describe("Where that file is in your sandbox, e.g. userscripts/pr-sizes.user.js. Shown to the person beside the code.");
const scriptId = required.describe("The script's id, from `scripts`.");

export const SCRIPT_TOOLS: readonly McpTool<SandboxDesk>[] = [
    tool({
        name: `scripts`,
        description:
            "The user scripts installed in this browser: yours with their ids, each running or why not, and any install still waiting for the person. Scripts are code you write that the person installs in their browser; they run on every visit to their sites, with you gone. Needs the card's scripts switch.",
        effect: `read`,
        input: z.object({}),
        run: async (_, desk: SandboxDesk) => textResult(await describeScripts(desk)),
    }),
    tool({
        name: `script_try`,
        description:
            "Run a script you are writing once, on a page, and read what it did: what it returned, what it threw, what it logged with intentic.log. Nothing is installed and nothing persists. Runs as an installed script would, in a world of its own that the page cannot see, on a site you may click and type on. This browser cannot hold it to the hosts its @connect names. The person is asked first, once per site for a while.",
        effect: `destructive`,
        input: z.object({
            source,
            settle: z
                .number()
                .min(0)
                .max(TRY_SETTLE_LIMIT_S)
                .default(0.5)
                .describe("Seconds to keep collecting its log after it returns, for what it does later. Default 0.5."),
            tab: z.number().int().optional().describe("Which tab, from `tabs`. Omit for the one you opened last."),
        }),
        run: async ({ source: code, settle, tab }, desk: SandboxDesk) => textResult(await tryScript(desk, code, settle, tab)),
    }),
    tool({
        name: `script_install`,
        description:
            "Ask the person to install a user script: their browser shows its code and its sites, and says that it can send what it sees anywhere, since this browser cannot hold it to the hosts its @connect names. Only their click installs it. It then runs on every page its @match names until they or you turn it off. Every @match must be a site you may click and type on. Answers once they decide, or after a while that it is still waiting for them.",
        effect: `write`,
        input: z.object({ source, from: filePath }),
        run: async ({ source: code, from }, desk: SandboxDesk) => textResult(await askFor(desk, code, from, undefined)),
    }),
    tool({
        name: `script_update`,
        description: "Replace one of your installed scripts' code. The person reviews every change like an install, as a diff.",
        effect: `write`,
        input: z.object({ id: scriptId, source, from: filePath }),
        run: async ({ id, source: code, from }, desk: SandboxDesk) => textResult(await askFor(desk, code, from, await own(desk, id))),
    }),
    tool({
        name: `script_toggle`,
        description: "Turn one of your installed scripts off, or back on. One the person turned off stays off until they turn it on.",
        effect: `write`,
        input: z.object({ id: scriptId, on: z.boolean() }),
        run: async ({ id, on }, desk: SandboxDesk) => textResult(await turnScript(desk, id, on)),
    }),
    tool({
        name: `script_remove`,
        description: "Remove one of your installed scripts from this browser, with its log and what it kept in intentic.storage.",
        effect: `destructive`,
        input: z.object({ id: scriptId }),
        run: async ({ id }, desk: SandboxDesk) => textResult(await removeScript(desk, id)),
    }),
    tool({
        name: `script_logs`,
        description:
            "What one of your installed scripts logged on the pages it ran on, newest first: every uncaught error, and every intentic.log, warn and error line. The way to see a script work, or fail, after you are gone.",
        effect: `read`,
        input: z.object({ id: scriptId, clear: z.boolean().default(false).describe("Empty the log after reading it.") }),
        run: async ({ id, clear }, desk: SandboxDesk) => textResult(await scriptLogs(desk, id, clear)),
    }),
];
