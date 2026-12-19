import { opt } from "../../opt.js";
import { RESERVED_MCP_SERVER_NAMES } from "@intentic/sandbox-contract/policy/reserved-servers";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { accountSitesOf } from "../../browser/tools/account-hosts.js";
import { browserServersOf, type BrowserTurnTools } from "../../browser/tools/browser-tools.js";
import { mcpToolsOf } from "../../capabilities/mcp-tools.js";
import type { Services } from "../../composition.js";
import { extensionMcpToolsOf } from "../../extensions/backend/extension-mcp.js";
import type { ExtensionHost } from "../../capabilities/extension-inventory/installed-extensions.js";
import { peerToolsOf } from "../../peers/peer-tools.js";
import type { AgentTool } from "./agent-tools.js";
import type { TurnLease } from "./turn-mounts.js";

// A turn's remote MCP servers, the browser stack's facts the prompt and the session observer read, and the release its
// loop calls when the turn ends: the turn's bearer stops reaching its mounts then, and its browser routers close.
export interface TurnRemoteTools {
    readonly tools: AgentTool[];
    readonly browser: BrowserTurnTools;
    // Whether the sandbox's own desktop (desktop/desktop-tools.ts) is mounted, so the prompt names it only then.
    readonly desktop: boolean;
    // Whether a linked sandbox's or a contact's server is mounted, so the `contacts` skill is listed (withheld-tools.ts).
    readonly guests: boolean;
    // The turn's lease, so the daemon's own servers (daemon-servers.ts) ride the same bearer and end with the same release,
    // and hand it the turn's watchdog hold once their relay exists.
    readonly lease: Pick<TurnLease, "open" | "holdWith">;
    readonly release: () => void;
}

// What a turn mounts through the daemon's MCP door. Named, because the suites' one stand-in for it (turn-mounts.testing.ts)
// is typed by it: a mount a turn starts reading is a compile error there, not a throw in every suite that plans a turn.
export type TurnMountDeps = Pick<Services, "turnMounts" | "browserRouters" | "desktopServers" | "linkMounts" | "contactMounts">;

// `accountSignInUrls` optional, so a suite's stand-in that predates it composes the same mounts minus the steer.
export type TurnToolsDeps = TurnMountDeps & Pick<Services, "tools"> & Partial<Pick<Services, "accountSignInUrls">> & ExtensionHost;

// Every MCP server a turn may reach, as one list every runtime projects the same way: the daemon's own internal tools,
// the workspace's mcp-kind capabilities, and, through the daemon's one MCP door on a lease of this turn's own, the
// connected machines, linked sandboxes and browsers it was granted, its extension cards' endpoints and its browser routers. One composer
// for every runtime, so a capability the owner connected can't reach one loop and miss another. Internal first; a
// same-named later entry overrides, matching mcpServersOf's last-wins merge, so the browsers (reserved names) come last.
// The guests, a linked sandbox's server and a contact's, are named by another sandbox, so none of them ever replaces
// another server: a contact's is named clear of every other name the turn mounts (s2s/contacts/contact-mounts.ts), and
// any guest that still names a daemon server or one mounted before it is left out (withoutShadowing).
export const turnToolsOf = async (
    services: TurnToolsDeps,
    granted: readonly Capability[],
    turn: {
        readonly conversationId?: string | undefined;
        // Whether the role may drive a browser at all (its `browser` power); signed-in accounts ride their cards.
        readonly anonymousBrowser: boolean;
        // Whether the role may run programs (its `shell` power). The sandbox's desktop starts any program, so it is
        // mounted only with this as well; required, so no arm hands it to a role with no shell by forgetting to say.
        readonly shell: boolean;
        // The role's `extensions` shelf: which extensions' card-less tool servers mount. Undefined means every one;
        // required, so no arm mounts them all by forgetting to say.
        readonly extensions: readonly string[] | undefined;
        // The runtime keeps its session's MCP config across turns (ACP): the turn rides the conversation's bearer while
        // no other turn holds it (turn-mounts.ts).
        readonly warmSession?: boolean;
        readonly cleanOutput?: boolean;
        // The longest the runtime's MCP client waits on one call, where nothing can tell it longer (LeaseOptions).
        readonly clientCeilingMs?: number;
        // The most characters of one result's text the turn's CLI hands over, where its profile lowers its cap (LeaseOptions).
        readonly resultChars?: number;
    },
): Promise<TurnRemoteTools> => {
    const lease = services.turnMounts.lease(turn.conversationId, {
        warmSession: turn.warmSession === true,
        // What the turn holds, told to an extension tool's call (extensions/turn/tool-grants.ts).
        granted: granted.map((capability) => capability.id),
        ...opt("cleanOutput", turn.cleanOutput),
        ...opt("clientCeilingMs", turn.clientCeilingMs),
        ...opt("resultChars", turn.resultChars),
    });
    try {
        // The sites the turn's signed-in accounts are on, so the credential-free browser can name the right door when
        // it is pointed at one (browser/tools/account-hosts.ts).
        const signInUrls = services.accountSignInUrls;
        const sites = signInUrls === undefined ? {} : await accountSitesOf(granted, signInUrls);
        const [extension, browser] = await Promise.all([
            extensionMcpToolsOf(services, granted, lease, turn.extensions),
            browserServersOf(
                granted,
                services.workspace.root,
                { routers: services.browserRouters, lease },
                turn.anonymousBrowser,
                turn.conversationId,
                sites,
            ),
        ]);
        // Mounted beside the browsers rather than by browser-tools.ts, since the desktop builds on the browser stack's
        // display: the same pack brings it. It needs the role's browser power and its shell power (desktop-tools.ts).
        const desktop = services.desktopServers(lease, { browser: turn.anonymousBrowser, shell: turn.shell });
        const own = [
            ...services.tools,
            ...mcpToolsOf(granted, lease),
            ...peerToolsOf("device", granted, lease),
            ...peerToolsOf("webext", granted, lease),
            ...peerToolsOf("phone", granted, lease),
        ];
        // The owner's other sandboxes this turn may hand work to, each a server of its own like a computer, and the
        // contacts it may use (s2s/contacts/contact-mounts.ts), named clear of every server above and below.
        const links = withoutShadowing(services.linkMounts(granted, lease, turn.conversationId), [...own, ...extension, ...browser.servers, ...desktop]);
        const taken = new Set([...own, ...links, ...extension, ...browser.servers, ...desktop].map((tool) => tool.name));
        const contacts = withoutShadowing(await services.contactMounts(granted, lease, turn.conversationId, taken), [...own, ...links, ...extension, ...browser.servers, ...desktop]);
        return {
            tools: [...own, ...links, ...contacts, ...extension, ...browser.servers, ...desktop],
            browser,
            desktop: desktop.length > 0,
            guests: links.length + contacts.length > 0,
            lease: { open: lease.open, holdWith: lease.holdWith },
            release: lease.release,
        };
    } catch (error) {
        lease.release();
        throw error;
    }
};

/** The guests (a linked sandbox's servers, a contact's) that name no daemon server and none of `hosts`, in order. */
export const withoutShadowing = (guests: readonly AgentTool[], hosts: readonly AgentTool[]): AgentTool[] => {
    const held = new Set([...RESERVED_MCP_SERVER_NAMES, ...hosts.map((tool) => tool.name)]);
    return guests.filter((guest) => {
        if (held.has(guest.name)) {
            return false;
        }
        held.add(guest.name);
        return true;
    });
};
