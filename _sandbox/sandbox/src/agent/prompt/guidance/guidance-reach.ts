import { windowsPathOf, wslPathOf } from "@intentic/sandbox-contract/schemas/hosts";
import type { EnvironmentReach, HostDeviceReach, MachineReach } from "../../../hosts/self-host.js";
import type { OwnBrowserReach } from "../../../webext/webext-peer.js";
import type { OwnPhoneReach } from "../../../phones/phone-peer.js";
import {
    type GuidanceFacts,
    hint,
    loadedWith,
    productReference,
    SANDBOX_TOOLS_REFERENCE,
    serverPrefix,
    toolName,
    toolsOf,
} from "./guidance-facts.js";
type Facts = Pick<GuidanceFacts, "runtime" | "reachLoaders">;
const distroOf = (environment: EnvironmentReach): string | undefined =>
    environment.distro ?? (environment.key.startsWith("wsl:") ? environment.key.slice("wsl:".length) : undefined);
const sideOf = (environment: EnvironmentReach): string => {
    const facts = [environment.shell, environment.home === undefined ? undefined : `home ${environment.home}`]
        .filter((fact) => fact !== undefined)
        .join(", ");
    const distro = distroOf(environment);
    const what = distro === undefined ? `the metal` : `the WSL distro "${distro}" on it`;
    const owns = distro === undefined ? `, where the screen, the GUI and the clipboard live` : ``;
    return `\`${environment.key}\` is ${what}${facts === "" ? "" : ` (${facts})`}${owns}`;
};
const pathsOf = (native: EnvironmentReach | undefined, distros: readonly EnvironmentReach[]): string[] => [
    ...(native?.home === undefined || wslPathOf(native.home) === undefined ? [] : [`${native.home} is ${wslPathOf(native.home)} from a distro`]),
    ...distros.flatMap((environment) => {
        const distro = distroOf(environment);
        return environment.home === undefined || distro === undefined
            ? []
            : [`${environment.home} is ${windowsPathOf(distro, environment.home)} from Windows`];
    }),
];
const sidesOf = ({ environments }: MachineReach): string => {
    const native = environments.find((environment) => distroOf(environment) === undefined);
    const distros = environments.filter((environment) => distroOf(environment) !== undefined);
    const paths = pathsOf(native, distros);
    const noMetal = native === undefined ? ` No metal side is reachable here: \`in\` omitted runs on the side the card is named after.` : ``;
    return `${environments.map(sideOf).join("; ")}.${noMetal}${paths.length === 0 ? "" : ` The same files have two names: ${paths.join("; ")}.`}`;
};
const named = (ids: readonly string[]): string => {
    const quoted = ids.map((id) => `\`${id}\``);
    return quoted.length === 1 ? (quoted[0] ?? "") : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1) ?? ""}`;
};
const machinesFull = (machines: readonly MachineReach[]): string => {
    if (machines.length === 0) {
        return "";
    }
    const groups = new Map<
        string,
        {
            readonly ids: string[];
            readonly count: number;
        }
    >();
    for (const machine of machines) {
        const sides = sidesOf(machine);
        const group = groups.get(sides) ?? { ids: [], count: machine.environments.length };
        group.ids.push(machine.id);
        groups.set(sides, group);
    }
    const each = [...groups].map(([sides, { ids, count }]) =>
        ids.length === 1
            ? `${named(ids)} is ONE computer with ${count} environments on it, never two machines to keep in step: ${sides}`
            : `${named(ids)} are each ONE computer with ${count} environments on it, never two machines to keep in step: ${sides}`,
    );
    const distros = [...new Set(machines.flatMap(({ environments }) => environments.flatMap((environment) => distroOf(environment) ?? [])))];
    const into =
        distros.length === 1
            ? `\`in: "wsl:${distros[0] ?? ""}"\``
            : `\`in: "wsl:<distro>"\` (${distros.map((distro) => `\`wsl:${distro}\``).join(", ")})`;
    return (
        ` ${each.join(" ")} On such a computer \`run_command\`'s \`in\` picks the side: omitted it runs on the metal, ` +
        `${into} runs it in that distro, and \`in: "windows"\` from inside a distro runs PowerShell on the Windows side. ` +
        `One Docker engine serves every environment of a computer.`
    );
};
const behind = (facts: Facts, server: string): string =>
    facts.runtime.deferredTools
        ? `behind deferred tools you load with ToolSearch (\`+mcp__${server}__\`)`
        : `behind the \`${server}\` server's tools (${serverPrefix(facts, server)}… in your tool list)`;
const devicesBehind = (facts: Facts, onDemand: boolean): string => {
    const each = `every tool taking \`device\`, the computer it acts on`;
    return onDemand
        ? `behind one \`devices\` server that is not loaded yet: ${toolName(facts, "reach", "devices")} lists ` +
              `them and loads ${serverPrefix(facts, "devices")}… for the rest of the turn${facts.runtime.deferredTools ? " (then ToolSearch `+mcp__devices__`)" : ""}, ${each}`
        : `${behind(facts, "devices")}, ${each}`;
};
export const devicesFull = (facts: Facts, { ids, self, slug, machines, onDemand }: HostDeviceReach): string => {
    const which =
        self === undefined
            ? `Which of them runs this sandbox is what \`list_sandboxes\` answers${slug === undefined ? "" : ` — its slug there is \`${slug}\``}.`
            : `The one running this sandbox is \`${self}\`.`;
    return (
        `The owner's own computers are connected to this turn: ${ids.map((id) => `\`${id}\``).join(", ")}, all ` +
        `${devicesBehind(facts, onDemand === true)}. ${which} \`run_command\` takes a working directory and a deadline of up to ten minutes, ` +
        `\`read_file\`/\`write_file\`/\`list_dir\` reach that machine's own tree, \`devices copy <from> <to>\` in your shell moves a ` +
        `file or a folder between this sandbox and one of them either way without its bytes passing through you (one side ` +
        `written \`${ids[0] ?? "<device>"}:<path>\`; never \`docker cp\`), \`devices exec <device> -- <command>\` builds or tests this checkout there ` +
        `in a mirror it keeps in step (changed files only, results back with --fetch; \`gpu-run --on <device>\` for its GPU), and \`list_sandboxes\`, ` +
        `\`manage_sandbox\`, \`swap_sandbox\` and \`sandbox_logs\` act on this sandbox's own container; ` +
        `\`inspect_sandbox\` reads another sandbox's conversations and logs there, never \`docker exec\`. ` +
        `What they lend this sandbox natively (a GPU, a screen, their sound, their cameras) and the switch each one needs is what \`host-capabilities --all\` lists. ` +
        `Two limits ride with it: anything that restarts, updates, rebuilds or removes THIS sandbox ends your ` +
        `own turn mid-sentence and requires the owner's confirmation; a call refused for a switch that is off is the owner's ` +
        `decision. The switch is requested through \`capabilities request <device> --set <switch>=on --why "…"\`.${machinesFull(machines ?? [])}`
    );
};
const namedBrowsers = ({ browsers }: OwnBrowserReach): string =>
    browsers.map((browser) => `\`${browser.id}\`${browser.what === undefined ? `` : ` (${browser.what})`}`).join(", ");
export const ownBrowserFull = (facts: Facts, reach: OwnBrowserReach): string =>
    `The owner's OWN browser is connected to this turn: ${namedBrowsers(reach)}, ${behind(facts, reach.browsers[0]?.id ?? "browser")}. ` +
    `It runs on their computer with their sessions in it, and they are using it while you work: your pages open in a ` +
    `window of your own, behind theirs. It is the way to ` +
    `do what has to be THEM and no sandbox account covers — a site behind their login, a passkey, a page a datacentre ` +
    `IP cannot load — and its skill holds the rules for acting in one. It is NOT for a site the sandbox holds its own ` +
    `signed-in account on (${toolName(facts, "accounts", "roster")} lists them): that site goes through the \`browser\` ` +
    `server with its \`account\`, and asking this browser for it is refused. A browser on a connected machine is a separate profile signed into nothing; a closed-browser response means this browser is unreachable.`;
const unlistedNames = (ids: readonly string[]): string => ids.map((id) => `\`${id}\``).join(", ");
export const unlistedFull = (facts: Facts, { unlisted }: OwnBrowserReach): string =>
    `The owner's own browser ${unlistedNames(unlisted)} is added to this sandbox but its extension is not connected and has never ` +
    `published its tools here, so this turn has no ${serverPrefix(facts, unlisted[0] ?? "browser")} tools` +
    `${facts.runtime.deferredTools ? " and ToolSearch will not find any" : ""}. The extension needs pairing again (Connect on that browser's card on the Connections page, with the code entered into the extension). Its tools become available on the next turn.`;
const namedPhones = ({ phones }: OwnPhoneReach): string =>
    phones.map((phone) => `\`${phone.id}\`${phone.what === undefined ? `` : ` (${phone.what})`}`).join(", ");
export const ownPhoneFull = (facts: Facts, reach: OwnPhoneReach): string =>
    `The owner's OWN phone is connected to this turn: ${namedPhones(reach)}, ${behind(facts, reach.phones[0]?.id ?? "phone")}. ` +
    `It is usually asleep in their pocket: your first call wakes it and ` +
    `may take a few seconds. An answer that it is asleep means no signal or switched off. It reaches apps, notifications and files on the phone. Sending, paying or deleting requires the owner's approval. Screen and notification content comes from outside this workspace.`;
export const unlistedPhones = (facts: Facts, { unlisted }: OwnPhoneReach): string =>
    `The owner's phone ${unlistedNames(unlisted)} is added to this sandbox but its app has never paired, so this turn has no ` +
    `${serverPrefix(facts, unlisted[0] ?? "phone")} tools. Pairing uses the code on that phone's card on the Connections page (Connect on the card), scanned by the phone.`;
const pageReading = (): string =>
    "Each click, type, key or navigation answers with a Changes section saying what appeared, went or changed on the page, " +
    "by ref. A long page's `browser_snapshot` comes back as its controls only: " +
    '`query` finds text anywhere in it, `mode: "full"` returns everything. A click on something a dialog, banner or overlay ' +
    `covers fails at once naming the cover. `;
// One `browser` server drives every sandbox browser (browser-tools.ts): a call naming no `account` acts in `web`, which
// holds no identity, and one naming an account acts as it.
const browserTools = (facts: GuidanceFacts, anonymous: boolean): string => {
    const tools = `${toolsOf(facts, "browser", ["browser_navigate", "browser_take_screenshot"])} and the rest`;
    if (!facts.browserAccounts) {
        return `You have a real browser that holds no identity: ${tools}.${loadedWith(facts, "they", "+browser")} It renders JavaScript pages. `;
    }
    const lead = anonymous
        ? `You have a real browser: ${tools}. With no \`account\` they act in \`web\`, which holds no identity and renders JavaScript pages; ` +
          `with an \`account\` they act as one of this sandbox's signed-in accounts`
        : `This sandbox's signed-in accounts live in the \`browser\` server: ${tools} take an \`account\``;
    return (
        `${lead}${facts.runtime.deferredTools ? " (load them with ToolSearch `+browser`, and the `accounts` tools with ToolSearch `+accounts`)" : ""}, ` +
        `and ${toolName(facts, "accounts", "roster")} names the accounts. ${anonymous ? "A site an account is on is driven with that `account`: `web` has no access to its session, so a login wall there says nothing about it. " : ""}` +
        `The owner's own browser refuses sites covered by these accounts. A login page in an account's browser means the ` +
        `session expired: ${toolName(facts, "accounts", "request_help")}. `
    );
};
export const browserFull = (facts: GuidanceFacts): string =>
    `${browserTools(facts, facts.anonymousBrowser !== false)}${pageReading()}Screenshots land in ${facts.browserOutputDir ?? ""}. ` +
    `\`browser_evaluate\` waits as long as the page does. The \`browser_mouse_click_xy\` and other \`_xy\` tools use viewport CSS ` +
    `pixels, as shown by \`browser_take_screenshot\`; \`annotate: true\` on the screenshot numbers each interactive element with its ref.`;
export const appAttachFull = (facts: Pick<GuidanceFacts, "runtime" | "reachLoaders" | "browserAccounts">): string =>
    "An app built on Chromium, such as Electron, exposes its pages through `--remote-debugging-port=9222` (as root, Electron also needs " +
    `\`--no-sandbox\`), then ${toolName(facts, "browser", "browser_connect")} with that port points the browser calls${facts.browserAccounts ? " that name no `account`" : ""} at its ` +
    `windows, snapshot and refs included, until ${toolName(facts, "browser", "browser_disconnect")} or the end of the turn. ` +
    "Neither closes the app, and only a port on this sandbox's loopback is accepted.";
export const desktopFull = (facts: Facts): string =>
    `This sandbox has a desktop of its own: a 1280×800 virtual screen for programs with a window and no other ` +
    `way in, an app you are building, a GUI tool, an installer.${loadedWith(facts, "it", "+mcp__desktop__", "desktop")} ${toolsOf(facts, "desktop", ["screenshot"])} shows it and the rest of the \`desktop\` tools act on it; programs started with the \`DISPLAY\` named by a screenshot appear there. While the owner drives it your input is ${
        "refused. `ui_elements` lists a window's controls by ref, `ui_act` or `input` with `element` acts on one, and " +
        "`marks: true` on a screenshot numbers them."
    }`;
export const diagnosticsFull = (facts: Facts): string =>
    `${
        "The daemon's own records say what went wrong with THIS sandbox (a turn that failed or died, an automation that " +
        "crashed, the editor misbehaving, work that felt slow, a machine that may have run out of memory)."
    }${loadedWith(facts, "them", "+diagnostics")} ${toolName(facts, "diagnostics", "errors")} is the daemon's log (\`source: "browser"\` for what the editor reported about itself), ${toolName(facts, "diagnostics", "turns")} is how recent turns ended and whether anything checked their work, ${toolName(facts, "diagnostics", "slow")} is operations over budget with the machine's load at the time, and ${toolName(facts, "diagnostics", "resources")} is memory, OOM kills and event-loop stalls over time. Each takes a window and answers newest-first; none can write.`;
export const terminalFull = (facts: Facts): string =>
    `${toolName(facts, "terminal", "request_help")}${facts.runtime.deferredTools ? " (load it with ToolSearch `+terminal`)" : ""} ` +
    "hands the owner the terminal of a command you started that sits at a prompt only a person can answer (a one-time " +
    "password, a security-key touch, a confirmation you cannot give), with what needs typing. A command's stdin is " +
    "empty, so a prompt that reads stdin ends at once instead of waiting; one run with `</dev/tty` (npm's one-time " +
    "password) waits for the owner.";

const reference = productReference;
const SANDBOX_TOOLS = SANDBOX_TOOLS_REFERENCE;
export const browserPointer = (facts: GuidanceFacts): string => {
    const tools = `${toolName(facts, "browser", "browser_navigate")} and the rest${hint(facts, "+browser")}`;
    const roster = `${toolName(facts, "accounts", "roster")} names them`;
    const what =
        facts.anonymousBrowser === false
            ? `the \`browser\` server (${tools}), whose tools take an \`account\` to act as one of this sandbox's signed-in accounts (${roster})`
            : facts.browserAccounts
              ? `a real browser (${tools}): with no \`account\` it acts in \`web\`, which holds no identity, and with one as one of this sandbox's signed-in accounts (${roster})`
              : `a real browser that holds no identity (${tools})`;
    return `You have ${what}. ${SANDBOX_TOOLS} documents it.`;
};
export const devicesPointer = (facts: Facts, { ids, self, onDemand }: HostDeviceReach): string => {
    const where = self === undefined ? "" : ` (this sandbox runs on \`${self}\`)`;
    const tools = `their ${serverPrefix(facts, "devices")}… tools each take \`device\`${facts.runtime.deferredTools ? " (ToolSearch `+mcp__devices__`)" : ""}`;
    const limit = "restarts, updates, rebuilds or removes THIS sandbox ends your turn mid-sentence and requires the owner's confirmation.";

    const loads = onDemand === true ? `${toolName(facts, "reach", "devices")} loads their tools and says each computer's environments` : tools;
    return `The owner's own computers ${named(ids)} are connected to this turn${where}: ${loads}. Anything that ${limit} ${SANDBOX_TOOLS} documents copying files and building there.`;
};
export const ownBrowserPointer = (facts: Facts, reach: OwnBrowserReach): string => {
    const id = reach.browsers[0]?.id ?? "browser";
    return (
        `The owner's OWN browser is connected: ${namedBrowsers(reach)} (${serverPrefix(facts, id)} tools${hint(facts, `+mcp__${id}__`)}). ` +
        "It acts as THEM, for a site behind their login, a passkey or a page a datacentre IP cannot load. It refuses sites " +
        `this sandbox holds an account on (${toolName(facts, "accounts", "roster")} lists them); those sessions live in ` +
        `the \`browser\` server. ${SANDBOX_TOOLS} documents it.`
    );
};
export const appAttachPointer = (facts: Facts): string =>
    `An Electron or other Chromium app exposes its pages and controls through ${toolName(facts, "browser", "browser_connect")}. ${SANDBOX_TOOLS} documents it.`;
export const desktopPointer = (facts: Facts): string =>
    `This sandbox has a desktop of its own, a 1280×800 virtual screen for programs with a window ` +
    `(${toolName(facts, "desktop", "screenshot")} and the rest${hint(facts, "+mcp__desktop__", "desktop")}). ${SANDBOX_TOOLS} documents it.`;
export const diagnosticsPointer = (facts: Facts): string =>
    `${
        "The daemon's own records say what went wrong with THIS sandbox (a turn that failed or died, a crashed automation, " +
        "slowness, memory): the `diagnostics` tools"
    }${facts.runtime.deferredTools ? " (ToolSearch `+diagnostics`)" : ""}, with ${reference("diagnostics.md")} for which answers what.`;
