import type { SandboxDefinition } from "@intentic/sandbox-contract/state/definition";
import { stateFileFor } from "@intentic/sandbox-contract/state/state-portability";
import { grantsDocument } from "../grants/grants.js";
import { HISTORY_STATE_FILES } from "../store/evolution/history-state.js";
import { DEFINITION_SOURCES, DEFINITION_WORKSPACE, definedSettings, definitionDiff, DefinitionFormatError, emitDefinitionToml, parseDefinitionToml, settingsDefinition, settingsDrift, unreadableDefinition } from "./definition.js";
import { deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";

// Round-trip promises: emit then parse is byte-identical, emission is deterministic, and a bad document fails naming
// the field.

const definition: SandboxDefinition = {
    schemaVersion: 1,
    name: "wilson",
    environment: {
        baseImage: "ghcr.io/intentic/sandbox:stable",
        // Backslashes and double quotes must survive the multi-line literal block verbatim.
        dockerfile: 'RUN apt-get update \\\n  && apt-get install -y ffmpeg\nENV GREETING="hello world"\n',
        hardware: { gpu: true, memoryMb: 32_768, processor: "x64" },
        // Nix's own strings open with two single quotes, which the literal block takes as they are.
        nix: { "packages.nix": "{ pkgs }: [\n  pkgs.ripgrep\n]\n", "own/shell.nix": "''echo \\ hi''" },
    },
    workspace: { remote: "https://github.com/example/workspace.git", ref: "main" },
    repositories: [
        { id: "intentic", remote: "https://github.com/example/intentic.git", ref: "main" },
        { id: "clients/site", remote: "git@github.com:example/site.git" },
    ],
    capabilities: [{ id: "linear", kind: "mcp", config: { url: "https://mcp.linear.app/sse" } }],
    secrets: ["OPENAI_API_KEY", "SLACK_WEBHOOK_URL"],
    settings: { workspaceMap: false, chatPages: false },
};

const NOTES = [{ subject: "Repository scratch", detail: "No remote configured." }];

test.each<[string, SandboxDefinition, Parameters<typeof emitDefinitionToml>[1]]>([
    ["every section", definition, []],
    ["what the export left out, as comments", definition, NOTES],
    ["a dockerfile the literal block cannot hold", { ...definition, environment: { dockerfile: "RUN echo '''tricky'''\n" } }, []],
    ["only the hardware it needs", { ...definition, environment: { hardware: { processor: "arm64" } } }, []],
    ["a dockerfile without a final newline", { ...definition, environment: { dockerfile: "RUN true" } }, []],
])("emit then parse is the identity, and emitting again gives the same bytes: %s", (_what, given, notes) => {
    const emitted = emitDefinitionToml(given, notes);
    expect(parseDefinitionToml(emitted)).toEqual(given);
    expect(emitDefinitionToml(parseDefinitionToml(emitted), notes)).toBe(emitted);
    expect(emitted.includes("Repository scratch")).toBe(notes === NOTES);
});

test.each([
    ["= this is not toml", /not readable as TOML/],
    ["schemaVersion = 2\n", /schemaVersion/],
    // An unknown capability kind is refused, not guessed at.
    ['schemaVersion = 1\n[[capabilities]]\nid = "x"\nkind = "warp-drive"\nconfig = { }\n', /capabilities/],
    // A key the schema would strip is named instead of dropped in silence.
    ["schemaVersion = 1\nsurprise = true\n", /surprise/],
    // Hardware this build cannot check is refused, never read as met.
    ["schemaVersion = 1\n[environment.hardware]\ntpu = true\n", /tpu/],
    ['schemaVersion = 1\n[workspace]\nremote = "https://example.com/workspace.git"\nbranch = "release"\n', /branch/],
    [
        'schemaVersion = 1\n[[capabilities]]\nid = "linear"\nkind = "mcp"\nconfig = { url = "https://mcp.example.com", typo = true }\n',
        /capabilities\[0\]\.config\.typo/,
    ],
])("a document this daemon cannot read is refused, naming why: %j", (toml, why) => {
    const read = () => parseDefinitionToml(toml);
    expect(read).toThrow(DefinitionFormatError);
    expect(read).toThrow(why);
});

test("diff answers empty for agreement and one line per real difference", () => {
    expect(definitionDiff(definition, definition)).toEqual([]);

    const drifted: SandboxDefinition = {
        ...definition,
        repositories: [
            { id: "intentic", remote: "https://github.com/example/intentic.git", ref: "release" },
            { id: "extra", remote: "https://github.com/example/extra.git" },
        ],
        capabilities: [],
        secrets: ["OPENAI_API_KEY", "NEW_KEY"],
        settings: { workspaceMap: true },
    };
    expect(definitionDiff(definition, drifted).map((difference) => difference.subject)).toEqual([
        "Repository intentic", // ref changed
        "Repository extra", // in the definition, not here
        "Repository clients/site", // here, not in the definition
        "Connection linear", // here, not in the definition
        "Setting chatPages", // absent in target ⇒ default, differs from false
        "Setting workspaceMap",
        "Secret NEW_KEY", // named, no value stored
    ]);
});

// The emitter sorts keys and a live store keeps the order they were set in, so a sandbox compared with its own export
// must not read as drifted.
test("the same setting or connection with its keys in another order is no difference", () => {
    const keyed = (commands: Record<string, string>, config: Record<string, string>): SandboxDefinition => ({
        ...definition,
        settings: { offload: { commands, sessions: "auto" } } as SandboxDefinition["settings"],
        capabilities: [{ id: "linear", kind: "mcp", config } as unknown as SandboxDefinition["capabilities"][number]],
    });
    const live = keyed({ vitest: "a", "bun-test": "b" }, { url: "https://mcp.linear.app/sse", command: "x" });
    const exported = keyed({ "bun-test": "b", vitest: "a" }, { command: "x", url: "https://mcp.linear.app/sse" });
    expect(definitionDiff(live, exported)).toEqual([]);
});

test("the workspace section drifts in three directions, and a definition without one is not silence", () => {
    const { workspace: _dropped, ...unpublished } = definition;
    // Omitting a workspace against a published one is a real difference, not agreement by omission.
    expect(definitionDiff(definition, unpublished as SandboxDefinition)).toEqual([
        {
            subject: "Workspace",
            detail: "This workspace is published at https://github.com/example/workspace.git @ main; the definition names none.",
        },
    ]);
    expect(definitionDiff(unpublished as SandboxDefinition, definition)).toEqual([
        { subject: "Workspace", detail: "The definition names https://github.com/example/workspace.git @ main; this workspace has no remote." },
    ]);
    const moved: SandboxDefinition = { ...definition, workspace: { remote: "https://github.com/example/workspace.git", ref: "template" } };
    expect(definitionDiff(definition, moved).map((difference) => difference.subject)).toEqual(["Workspace"]);
});

test("a setting spelled at its default is no drift against one that omits it", () => {
    const explicit: SandboxDefinition = { ...definition, settings: { ...definition.settings, documentSearch: true } };
    expect(definitionDiff(definition, explicit)).toEqual([]);
});

test("a runner is handed the settings that differ from their defaults and nothing else, never where this sandbox sends its work", async () => {
    const offload = { commands: { "bun-test": "runner-omen" }, sessions: "auto" as const, landCheck: "runner-omen" };
    const services = { sandboxSettings: { get: async () => ({ chatPages: false, documentSearch: true, offload }) } };
    const scoped = await settingsDefinition(services as unknown as Parameters<typeof settingsDefinition>[0]);
    // A runner's tree arrives through the parent's git door, never by cloning a remote.
    const bare = { schemaVersion: 1 as const, environment: {}, repositories: [], capabilities: [], secrets: [] };
    expect(scoped).toEqual({ ...bare, settings: { chatPages: false } });
    // One line per differing key; a default stated on one side only is agreement, and `offload` is the parent's own.
    expect(settingsDrift({ ...bare, settings: { chatPages: false, documentSearch: true, offload } }, { ...bare, settings: {} })).toEqual([
        { subject: "Setting chatPages", detail: "This sandbox runs false; the runner has true." },
    ]);
});

// Copying a sandbox's own state onto its owner's computers is turned on for one sandbox by a person, so a file cannot.
test("a definition neither says nor sets the copy of the sandbox's own state", async () => {
    const services = { sandboxSettings: { get: async () => ({ chatPages: false, stateCopy: true }) } };
    expect((await settingsDefinition(services as unknown as Parameters<typeof settingsDefinition>[0])).settings).toEqual({ chatPages: false });
    const written: SandboxDefinition = { ...definition, settings: { chatPages: false, stateCopy: true } };
    expect(definedSettings(written)).toEqual({ chatPages: false });
    expect(definitionDiff({ ...definition, settings: { chatPages: false } }, written)).toEqual([]);
});

describe("a definition from an earlier release", () => {
    test("applies: retired settings are dropped and a host connection reads as a device", () => {
        const old = [
            "schemaVersion = 1",
            "",
            "[settings]",
            "hashlineEdits = true",
            "terseOutput = true",
            'personaRouting = "auto"',
            "",
            "[[capabilities]]",
            'id = "laptop"',
            'kind = "host"',
            'config = { platform = "linux", shell = "on", write = "on", screen = "off", control = "off", sandboxes = "off", destructive = "off" }',
            "",
        ].join("\n");
        const applied = parseDefinitionToml(old);
        expect(applied.settings).toEqual({ roleRouting: true });
        expect(applied.capabilities).toEqual([
            {
                id: "laptop",
                kind: "device",
                // A switch added since reads as its default: off.
                config: { ...deviceScopesOn(["shell", "write"]), platform: "linux" },
            },
        ]);
    });

    test("a field never seen before is still refused, and a newer release's file says to update", () => {
        const future = "# written by intentic 9.0.0\nschemaVersion = 1\n[settings]\nwarpDrive = true\n";
        // Our sentence, the section and the key are pinned; how zod words the refusal between them is zod's.
        expect(() => parseDefinitionToml(future)).toThrow(/this is TOML but not a sandbox definition: settings: .*"warpDrive"/);
        expect(unreadableDefinition(future, 'settings: Unrecognized key: "warpDrive"', "1.400.0").message).toBe(
            'this definition was written by intentic 9.0.0, newer than this sandbox (1.400.0); update the sandbox to apply it (settings: Unrecognized key: "warpDrive")',
        );
    });
});

// A yes the owner gave is theirs, not the workspace's: the lines they allowed with Always sit on the history volume in a file no
// export carries, so a definition applied elsewhere (or a clone of this workspace) governs its target by the owner's own
// safety.md and never by lines a different person allowed on a different sandbox's cards.
test("the owner's yeses are not part of any definition, and the file they sit in never travels", () => {
    const named = [...DEFINITION_SOURCES, ...DEFINITION_WORKSPACE.map((entry) => entry.path)];
    expect(named.filter((path) => path.includes(grantsDocument.path))).toEqual([]);
    expect(stateFileFor(grantsDocument.path, HISTORY_STATE_FILES)?.portability).toBe("identity");
    // The policy file is carried as the owner wrote it, and says what it does not hold.
    const safety = DEFINITION_WORKSPACE.find((entry) => entry.path === ".intentic/config/safety.md");
    expect(safety?.note).toContain("lines allowed with Always");
});

test("the Nix packages drift in three directions", () => {
    const { nix: _dropped, ...rest } = definition.environment;
    const none: SandboxDefinition = { ...definition, environment: rest };
    const other: SandboxDefinition = { ...definition, environment: { ...rest, nix: { "packages.nix": "{ pkgs }: [ pkgs.jq ]\n" } } };
    const said = (here: SandboxDefinition, there: SandboxDefinition) => definitionDiff(here, there).map(({ subject, detail }) => `${subject}: ${detail}`);
    expect(said(definition, none)).toEqual(["Nix packages: The definition declares none; this sandbox does."]);
    expect(said(none, definition)).toEqual(["Nix packages: The definition declares some; this sandbox has none."]);
    expect(said(definition, other)).toEqual(["Nix packages: The declaration differs from the definition's."]);
});

test("the hardware asked for drifts by what it comes to, not by how it is written", () => {
    const { hardware: _dropped, ...rest } = definition.environment;
    const asksNothing: SandboxDefinition = { ...definition, environment: rest };
    expect(definitionDiff(definition, asksNothing)).toEqual([
        {
            subject: "Hardware needs",
            detail: "The definition asks a computer for nothing in particular; this sandbox asks for a GPU, 32 GB of memory and an Intel or AMD processor (x64).",
        },
    ]);
    expect(definitionDiff(asksNothing, { ...asksNothing, environment: { ...rest, hardware: { gpu: false } } })).toEqual([]);
    expect(emitDefinitionToml({ ...asksNothing, environment: { ...rest, hardware: { gpu: false } } })).not.toContain("environment.hardware");
});
