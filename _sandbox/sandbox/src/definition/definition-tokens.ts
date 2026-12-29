import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import { holdsCredentialToken } from "@intentic/sandbox-contract/policy/credential-material";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SandboxDefinition } from "@intentic/sandbox-contract/state/definition";
import { parseHeaders } from "../endpoints/endpoint-config.js";

// The credentials no store knows for one, since they were typed into a field that is not a credential's: a sign-in inside
// a git remote or a server's address, a key in its query, an auth header among a model endpoint's extra ones. A
// definition is safe to publish, so each is left out of it and said; the sandbox itself keeps them where they are.

const WEB = /^\s*(?:https?|wss?):/i;
const ADDRESS = /^\s*(?:(?:https?|wss?):|[a-z][a-z\d+.-]*:\/\/)/i;

const KEY_NAME = /key(?!word)|token|secret|passw|passphrase|pwd|auth|credential|signature|session|jwt|^(?:code|pass|pat|sig)$/i;
// An unbroken run with letters and digits both, as keys are and names, dates and versions are not.
const KEY_VALUE = /(?=\w*\d)(?=\w*[a-z])\w{16,}/i;

// A query or a fragment ("?a=1&b=2") without the pairs that read as a key, by name or by value.
const withoutKeys = (part: string): string => {
    const kept = part
        .slice(1)
        .split("&")
        .filter((pair) => {
            const [name = "", value = ""] = pair.split(/=(.*)/s);
            return value === "" ? !KEY_VALUE.test(name) : !KEY_NAME.test(name) && !KEY_VALUE.test(value) && !holdsCredentialToken(value);
        })
        .join("&");
    return kept === "" ? "" : `${part.slice(0, 1)}${kept}`;
};

// An address without its password and keys, byte for byte as given when it holds none. A user name goes with them on the
// web, where a token is often the user, and stays elsewhere: git@ is how an ssh remote is reached.
export const publicAddress = (address: string): string => {
    if (!ADDRESS.test(address)) {
        return address;
    }
    const url = URL.parse(address);
    if (url === null) {
        // Git keeps a remote no parser reads; whatever stands before its host goes all the same.
        return WEB.test(address) ? address.replace(/\/\/.*@/s, "//") : address;
    }
    const [search, hash] = [withoutKeys(url.search), withoutKeys(url.hash)];
    const username = WEB.test(address) ? "" : url.username;
    if (url.username === username && url.password === "" && url.search === search && url.hash === hash) {
        return address;
    }
    return Object.assign(url, { username, password: "", search, hash }).href;
};

// Allowed by name, not denied by pattern: a gateway names its own auth header, and no list of those is ever complete.
const PUBLIC_HEADERS: ReadonlySet<string> = new Set([
    "accept",
    "accept-language",
    "anthropic-beta",
    "anthropic-version",
    "content-type",
    "http-referer",
    "openai-beta",
    "openai-organization",
    "openai-project",
    "user-agent",
    "x-title",
]);

// Lines that are no header (a comment, a loose paste) are never sent, and can hold a key as well as one that is.
const isPublicLine = (line: string): boolean => {
    const [header] = Object.entries(parseHeaders(line));
    return (
        line.trim() === "" ||
        (header !== undefined && PUBLIC_HEADERS.has(header[0].toLowerCase()) && publicAddress(header[1]) === header[1] && !holdsCredentialToken(header[1]))
    );
};

const publicConnection = (capability: Capability): { capability: Capability; omitted: NeedsAction[] } => {
    const config: Record<string, unknown> = { ...capability.config };
    const went: string[] = [];
    if (capability.kind === "endpoint" && capability.config.headers !== undefined) {
        const lines = capability.config.headers.split("\n");
        const dropped = lines.filter((line) => !isPublicLine(line));
        if (dropped.length > 0) {
            const kept = lines.filter(isPublicLine).join("\n");
            if (kept.trim() === "") {
                delete config["headers"];
            } else {
                config["headers"] = kept;
            }
            // Named only where the name is plainly one: what stands before a colon can be the key itself.
            const names = dropped.flatMap((line) => Object.keys(parseHeaders(line))).filter((name) => /^[a-z]+(?:-[a-z]+)*$/i.test(name));
            went.push(names.length === 0 ? "lines of its extra headers" : `its extra headers ${names.join(", ")}`);
        }
    }
    for (const [key, value] of Object.entries(config)) {
        if (key !== "headers" && typeof value === "string" && publicAddress(value) !== value) {
            config[key] = publicAddress(value);
            went.push(`the sign-in or key inside its ${key}`);
        }
    }
    if (went.length === 0) {
        return { capability, omitted: [] };
    }
    return {
        // SAFETY: the same kind's config, with an address still an address and the optional headers shorter or gone.
        capability: { ...capability, config } as Capability,
        omitted: [
            {
                subject: `Connection ${capability.id}`,
                detail: `It travels without ${went.join(" and ")}, which can hold a credential, and a definition never carries one. Enter that again on the Connections page.`,
            },
        ],
    };
};

const publicRemote = <Reference extends { readonly remote: string }>(subject: string, found: Reference): { found: Reference; omitted: NeedsAction[] } => {
    const remote = publicAddress(found.remote);
    return remote === found.remote
        ? { found, omitted: [] }
        : {
              found: { ...found, remote },
              omitted: [
                  {
                      subject,
                      detail: `Its remote held a sign-in, which a definition never carries. Sign in to ${URL.parse(remote)?.host || "its host"} on the target before bringing this in.`,
                  },
              ],
          };
};

/** A definition without the credentials its remotes, addresses and extra headers held, and a line for each entry that lost one. */
export const withoutTokens = (definition: SandboxDefinition): { definition: SandboxDefinition; omitted: NeedsAction[] } => {
    const workspace = definition.workspace === undefined ? undefined : publicRemote("The workspace itself", definition.workspace);
    const repositories = definition.repositories.map((repo) => publicRemote(`Repository ${repo.id}`, repo));
    const connections = definition.capabilities.map(publicConnection);
    return {
        definition: {
            ...definition,
            ...(workspace === undefined ? {} : { workspace: workspace.found }),
            repositories: repositories.map(({ found }) => found),
            capabilities: connections.map(({ capability }) => capability),
        },
        omitted: [...(workspace?.omitted ?? []), ...repositories.flatMap(({ omitted }) => omitted), ...connections.flatMap(({ omitted }) => omitted)],
    };
};
