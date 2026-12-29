import {
    type CapabilityContribution,
    contributionEffectsOf,
    type EffectMeaning,
    type ExtensionManifest,
    ExtensionManifestSchema,
    toolServersOf,
    walkMeaning,
} from "@intentic/extension-manifest";
import type { CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";

// Structured, computed side effects of adding a capability: pre-add disclosure and post-add strips, derived from the
// same contribution data the handlers consume, so no per-card list can drift. Lives in the catalog, not the wire
// contract; only the browser computes effects. A table, not a switch: a new kind is one entry, not a function arm.

export type CapabilityEffect =
    // Writes .agents/skills/<name>/SKILL.md; `name` is the instance id, or a fixed shared name for ssh/vpn.
    | { readonly kind: "skill"; readonly name?: string | undefined }
    // "agent-env": injected into the agent's environment each turn, never written to a file.
    // "disk": a 0600 file, or a vault field the manifest points at with a marker.
    | { readonly kind: "secret"; readonly exposure: "agent-env" | "disk" }
    // Git-clones into .intentic/records/plugins|extensions/<id>; `url` absent until the form field is filled.
    | { readonly kind: "clone"; readonly url?: string | undefined }
    // Bakes a Dockerfile fragment into the sandbox image overlay, needs a one-time owner rebuild.
    | { readonly kind: "image" }
    // Privileged runtime directive baked into the fragment: "net-admin" (vpn) or "privileged" (docker's dockerd).
    | { readonly kind: "runtime"; readonly level: "net-admin" | "privileged" }
    // Host GPUs passed into the sandbox (docker's gpu option); its own member, not a third `runtime` level, since
    // `--gpus=all` claims every GPU on a possibly shared machine, not just a container privilege.
    | { readonly kind: "gpu" }
    // Applied by restarting a process (docker's daemon.json), not rebuilding; cheap, but a restart takes every running
    // container down with it.
    | { readonly kind: "restart"; readonly process: string }
    // Runs an extension's declared long-lived background processes in the sandbox.
    | { readonly kind: "process"; readonly names: readonly string[] }
    // Registers an mcp__<id>__ server the agent connects to next turn.
    | { readonly kind: "mcp" }
    // Extension code runs inside the app with the owner's session; an owner-only trust decision.
    | { readonly kind: "trusted-code" }
    // Chromium profile at .intentic/local/browser/<id>, one per account; `platform` names what it's a profile of.
    | { readonly kind: "profile"; readonly platform: string }
    // Hands on a user-owned device; `grants` are the scopes ticked on the tile, enforced by its own agent.
    | { readonly kind: "machine"; readonly platform: string; readonly grants: readonly string[] }
    // The person's own browser, reached through an extension in it; its own member since the grant is bounded to sites
    // they allow one at a time, not the whole machine.
    | { readonly kind: "own-browser"; readonly platform: string; readonly grants: readonly string[] }
    // The person's own phone, reached through the app on it; its own member since what it may touch is what the person
    // also switched on in Android for that app, one kind of access at a time.
    | { readonly kind: "own-phone"; readonly platform: string; readonly grants: readonly string[] }
    // Where a conversation's turns go, nothing else changes; `url` is named to catch a typo'd host before the add.
    | { readonly kind: "endpoint"; readonly url: string }
    // Lets the agent spend real money; the only effect measured in dollars. The two ceilings are per-payment/per-day;
    // Which payments stop for a click is the owner's guardrail for payments (the sandbox's guardrails), not the card's.
    | { readonly kind: "spend"; readonly perPaymentUsd: string; readonly dailyUsd: string }
    // Mounts somebody's file server into the sandbox; `writable` is the whole decision, so it is its own row rather
    // than a config detail. `target` is //server/share, empty while the form is still blank.
    | { readonly kind: "mount"; readonly target: string; readonly writable: boolean }
    // Reaches the owner's ACCOUNT rather than this sandbox: the agent may create sandboxes on it. Its own row because
    // no other effect outlives the tile the way a sandbox somebody else's agent made does.
    | { readonly kind: "provision" };

export interface CapabilityEffectInput {
    readonly kind: CapabilityKind;
    // The instance name, the skill name for cli/browser.
    readonly id?: string | undefined;
    // Live form values, or a CapabilitySummary's secret-stripped config echo (hasToken/hasSecret booleans).
    readonly config: Record<string, string | number | boolean | undefined>;
    // The tile's contribution, the source of truth for its secret/fragment declarations (cli/browser/host).
    readonly contribution?: CapabilityContribution | undefined;
    // An installed extension's manifest, resolves its process/image contributions (unknowable before install).
    readonly manifest?: ExtensionManifest | undefined;
}

const filled = (value: string | number | boolean | undefined): boolean => typeof value === "string" && value.length > 0;
// The row for a credential kept on disk: typed into the form (`field`), or echoed as present on an installed instance.
const storedSecret = (config: CapabilityEffectInput["config"], field: string, echo: string): readonly CapabilityEffect[] =>
    filled(config[field]) || config[echo] === true ? [{ kind: "secret", exposure: "disk" }] : [];
const storedToken = (config: CapabilityEffectInput["config"]): readonly CapabilityEffect[] => storedSecret(config, "token", "hasToken");
const text = (value: string | number | boolean | undefined, fallback = ""): string => (filled(value) ? String(value) : fallback);
const cloneUrl = (config: CapabilityEffectInput["config"]): string | undefined => (filled(config["url"]) ? String(config["url"]) : undefined);
// Undefined until the address is a whole http(s) URL, so the row falls back rather than flickers while typing.
const host = (value: string | number | boolean | undefined): string | undefined => {
    if (!filled(value)) {
        return undefined;
    }
    try {
        const parsed = new URL(String(value));
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.host : undefined;
    } catch {
        return undefined;
    }
};
// Docker config keys living in daemon.json, not the image; setting any of them bounces dockerd on apply.
const ENGINE_OPTIONS = ["registryMirror", "insecureRegistries", "addressPool"] as const;

const KIND_EFFECTS: Record<CapabilityKind, (input: CapabilityEffectInput) => readonly CapabilityEffect[]> = {
    mcp: (input) => [{ kind: "mcp" }, ...storedToken(input.config)],
    cli: (input) => {
        // Without a contribution, secret falls back to hasSecret; the image row still waits on the contribution.
        const effects: CapabilityEffect[] = [{ kind: "skill", name: input.id }];
        const secret =
            input.contribution === undefined ? input.config["hasSecret"] === true : input.contribution.fields.some((field) => field.secret === true);
        if (secret) {
            effects.push({ kind: "secret", exposure: "agent-env" });
        }
        // What the card's own fields add, read off their meaning in the manifest schema: an image rebuild for a fragment or
        // a named pack (disclosed even when the pack may cost nothing, since only the daemon can tell if it's already
        // baked, and over-disclosing is the safe direction), an MCP server for a card that serves tools, whether through
        // its own `mcp` or its extension's `contributes.tools` naming it.
        const meant = new Set(input.contribution === undefined ? [] : contributionEffectsOf(input.contribution));
        if (
            input.contribution !== undefined &&
            input.manifest !== undefined &&
            toolServersOf(input.manifest).some((server) => server.perCard === input.contribution?.id)
        ) {
            meant.add("mcp");
        }
        if (meant.has("image")) {
            effects.push({ kind: "image" });
        }
        if (meant.has("mcp")) {
            effects.push({ kind: "mcp" });
        }
        return effects;
    },
    plugin: (input) => [{ kind: "clone", url: cloneUrl(input.config) }, ...storedToken(input.config)],
    extension: (input) => {
        const effects: CapabilityEffect[] = [{ kind: "trusted-code" }, { kind: "clone", url: cloneUrl(input.config) }, ...storedToken(input.config)];
        // What its contributions add, read off their meaning in the manifest schema: an image for an environment fragment,
        // its processes, an MCP server for its tools.
        const meant = new Set<EffectMeaning>();
        if (input.manifest !== undefined) {
            walkMeaning(
                ExtensionManifestSchema,
                { ...input.manifest, contributes: { ...input.manifest.contributes, capabilities: undefined } },
                (meaning) => {
                    if (meaning.effect !== undefined) {
                        meant.add(meaning.effect);
                    }
                },
            );
        }
        if (meant.has("image")) {
            effects.push({ kind: "image" });
        }
        if (meant.has("process")) {
            effects.push({ kind: "process", names: (input.manifest?.contributes?.processes ?? []).map((process) => process.name) });
        }
        if (meant.has("mcp")) {
            effects.push({ kind: "mcp" });
        }
        return effects;
    },
    ssh: () => [
        { kind: "secret", exposure: "disk" },
        { kind: "skill", name: "ssh" },
    ],
    vpn: () => [{ kind: "secret", exposure: "disk" }, { kind: "skill", name: "vpn" }, { kind: "image" }, { kind: "runtime", level: "net-admin" }],
    // Disclosure follows the provider: tor asks for nothing (no account, no container privilege, since it opens its own
    // SOCKS port); tunnel providers need net-admin, and only paste-your-own (wireguard) stores a credential.
    exit: (input) => {
        const provider = input.config["provider"] ?? "tor";
        const effects: CapabilityEffect[] = [{ kind: "skill", name: "geo" }, { kind: "image" }];
        if (provider !== "tor") {
            effects.push({ kind: "runtime", level: "net-admin" });
        }
        if (provider === "wireguard") {
            effects.push({ kind: "secret", exposure: "disk" });
        }
        return effects;
    },
    // The image row is cifs-utils; no runtime row, since every sandbox already carries the mount capability. The
    // credential is optional (a guest share stores none).
    netdisk: (input) => {
        const server = text(input.config["server"]);
        const share = text(input.config["share"]);
        return [
            { kind: "mount", target: server === "" || share === "" ? "" : `//${server}/${share}`, writable: input.config["access"] === "readwrite" },
            { kind: "skill", name: "netdisk" },
            { kind: "image" },
            ...storedSecret(input.config, "password", "hasPassword"),
        ];
    },
    // The `image` effect here is the overlay rebuild for --privileged, not new tooling; the gpu option adds real
    // tooling (container toolkit) and claims the host's GPUs, the one part the user chose.
    docker: (input) => [
        { kind: "image" },
        { kind: "runtime", level: "privileged" },
        ...(input.config["gpu"] === "on" || input.config["gpu"] === true ? [{ kind: "gpu" } as const] : []),
        // Any engine-family key set bounces dockerd on apply; shown while the user is still typing the value.
        ...(ENGINE_OPTIONS.some((key) => filled(input.config[key])) ? [{ kind: "restart", process: "dockerd" } as const] : []),
        { kind: "process", names: ["dockerd"] },
    ],
    browser: (input) => {
        // Which site the stored session belongs to: a site tile's `platform` slug IS the site, but a generic session's
        // tile is "website", so the typed address's host stands in instead, updating live while typed.
        const site = host(input.config["homeUrl"]) ?? host(input.config["loginUrl"]) ?? input.config["platform"];
        return [
            { kind: "skill", name: input.id },
            { kind: "image" },
            ...(typeof site === "string" && site !== "" ? [{ kind: "profile", platform: site } as const] : []),
            // Account password, typed by the daemon, never shown to the agent.
            ...storedSecret(input.config, "password", "hasPassword"),
        ];
    },
    identity: (input) => {
        // The standing consequence is the identity's shared browser profile, signed into the email's own provider;
        // named by the address's domain, keeping the local part (the user's name) off the row.
        const email = text(input.config["email"]);
        const domain = email.includes("@") ? email.slice(email.indexOf("@") + 1) : "";
        return [
            { kind: "skill", name: input.id },
            { kind: "image" },
            { kind: "profile", platform: domain === "" ? "email" : domain },
            // The identity's email password, typed by the daemon on the agent's behalf, never shown to it.
            ...storedSecret(input.config, "password", "hasPassword"),
        ];
    },
    device: (input) => {
        // Reads are the floor, the rest are toggles; unset falls to the schema defaults the untouched form posts.
        const grants = [
            ...(input.config["shell"] === "off" ? [] : ["run commands"]),
            "read files",
            ...(input.config["write"] === "on" ? ["write and trash files"] : []),
            ...(input.config["screen"] === "off" ? [] : ["capture the screen"]),
            ...(input.config["control"] === "on" ? ["use the mouse and keyboard"] : []),
            ...(input.config["sandboxes"] === "on" ? ["start and stop its sandboxes"] : []),
        ];
        return [{ kind: "machine", platform: String(input.config["platform"] ?? ""), grants }, { kind: "skill", name: input.id }, { kind: "mcp" }];
    },
    webext: (input) => {
        // Reading is the floor, the rest are toggles; unset falls to the schema defaults the untouched form posts.
        const grants = [
            ...(input.config["read"] === "off" ? [] : ["read the pages you allow"]),
            ...(input.config["act"] === "off" ? [] : ["click and type on them"]),
            ...(input.config["screenshot"] === "on" ? ["take screenshots"] : []),
            ...(input.config["cookies"] === "on" ? ["hand a site's session to this sandbox"] : []),
            ...(input.config["scripts"] === "on" ? ["run scripts it writes on the sites you allow"] : []),
        ];
        return [
            { kind: "own-browser", platform: String(input.config["platform"] ?? ""), grants },
            { kind: "skill", name: input.id },
            { kind: "mcp" },
        ];
    },
    phone: (input) => {
        // Unset falls to the schema defaults the untouched form posts.
        const grants = [
            ...(input.config["screen"] === "off" ? [] : ["see the screen"]),
            ...(input.config["control"] === "on" ? ["tap, swipe and type in the apps you allow"] : []),
            ...(input.config["files"] === "off" ? [] : ["read the folders you pick"]),
            ...(input.config["write"] === "on" ? ["change files in them"] : []),
            ...(input.config["notifications"] === "on" ? ["read notifications"] : []),
            ...(input.config["apps"] === "off" ? [] : ["open apps and links"]),
            ...(input.config["debug"] === "on" ? ["install apps it builds and read their logs"] : []),
        ];
        return [{ kind: "own-phone", platform: String(input.config["platform"] ?? ""), grants }, { kind: "skill", name: input.id }, { kind: "mcp" }];
    },
    // No `image`/`process` row: it rides the translator already in the image and already running. The extra headers are kept
    // as the key is, and one line says it of both.
    endpoint: (input) => [
        { kind: "endpoint", url: text(input.config["baseUrl"]) },
        ...[...storedSecret(input.config, "apiKey", "hasSecret"), ...storedSecret(input.config, "headers", "hasHeaders")].slice(0, 1),
    ],
    // The spawned ACP subprocess is the standing consequence; a pasted env block is a stored credential.
    agent: (input) => [
        { kind: "process", names: input.id === undefined || input.id.length === 0 ? [] : [input.id] },
        ...storedSecret(input.config, "env", "hasSecret"),
    ],
    // The standing consequence is the server the daemon runs; the model download is disclosed on the model field
    // itself. No `endpoint` row, since turns never leave, and no image or gpu row: the engine is baked, and it runs on
    // the CPU.
    localmodel: () => [{ kind: "process", names: ["llama-server"] }],
    // Deliberately no `secret` row: the signing key stays with the platform's custody provider and never enters the
    // sandbox. What it adds instead is the spend itself.
    wallet: (input) => [
        {
            kind: "spend",
            perPaymentUsd: text(input.config["perPaymentMaxUsd"], "1.00"),
            dailyUsd: text(input.config["dailyCapUsd"], "5.00"),
        },
        { kind: "skill", name: "wallet" },
    ],
    // The token is held by the daemon and never injected into the agent's env, so its `secret` row is `disk`: what the
    // agent gets is the door, not the credential. Every create still asks in chat.
    fleet: () => [{ kind: "provision" }, { kind: "secret", exposure: "disk" }, { kind: "skill", name: "fleet" }],
};

export const capabilityEffects = (input: CapabilityEffectInput): readonly CapabilityEffect[] => KIND_EFFECTS[input.kind](input);
