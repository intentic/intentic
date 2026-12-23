import { type CapabilityContribution, fieldApplies } from "@intentic/extension-manifest";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { LOCAL_MODEL_INSTANT, LOCAL_MODEL_WINDOW_DEFAULT, LOCAL_MODEL_WINDOWS, LOCAL_MODELS, localModelChoice, SshConfigSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { WebExtScopesSchema, type WebExtSwitch, webextSwitchedOff } from "@intentic/sandbox-contract/schemas/webext";
import { CAPABILITY_CATALOG, contributionEntry, coreFields, localModelMemory } from "./index.js";

// Real shapes from _extensions/connectors/intentic-extension.json, abridged to the card-relevant fields.
const postgres: CapabilityContribution = {
    id: "postgres",
    kind: "cli",
    catalog: {
        name: "PostgreSQL",
        logo: "postgresql",
        description: "Query your PostgreSQL database from the agent with psql.",
        category: "data",
        hint: "The agent queries your database with psql.",
        guide: { steps: ["No external token — use an existing DB user, ideally a read-only one."] },
    },
    fields: [
        { key: "host", label: "Host", placeholder: "db.example.com" },
        { key: "port", label: "Port", default: "5432" },
        { key: "user", label: "User", placeholder: "postgres" },
        { key: "password", label: "Password", secret: true },
        { key: "database", label: "Database", placeholder: "app" },
    ],
    env: { POSTGRES_URL: "postgresql://${user:uri}:${password:uri}@${host}:${port}/${database:uri}" },
    skill: "skills/postgres/SKILL.md",
    fragment: "env/postgres.Dockerfile",
};

const mysql: CapabilityContribution = {
    ...postgres,
    id: "mysql",
    catalog: { ...postgres.catalog, name: "MySQL", logo: "mysql" },
    fields: [
        { key: "host", label: "Host", placeholder: "db.example.com" },
        { key: "port", label: "Port", default: "3306" },
        { key: "user", label: "User", placeholder: "root" },
        { key: "password", label: "Password", secret: true },
        { key: "database", label: "Database", placeholder: "app" },
    ],
};

describe("contributionEntry", () => {
    it("derives the tile identity and fixed provider field from the contribution", () => {
        const tile = contributionEntry(postgres);
        expect(tile.id).toBe("postgres");
        expect(tile.kind).toBe("cli");
        expect(tile.name).toBe("PostgreSQL");
        expect(tile.logo).toBe("postgresql");
        expect(tile.category).toBe("data");
        expect(tile.hint).toBe(postgres.catalog.hint);
        expect(tile.guide).toBe(postgres.catalog.guide);
        expect(tile.fields[0]).toEqual({ key: "provider", label: "", value: "postgres" });
        expect(tile.fields.slice(1)).toEqual(postgres.fields);
    });

    it("keeps per-engine defaults the old merged sql tile got wrong", () => {
        const fields = contributionEntry(mysql).fields;
        expect(fields.find((field) => field.key === "port")?.default).toBe("3306");
        expect(fields.find((field) => field.key === "user")?.placeholder).toBe("root");
    });

    it("falls back to the extend category for unknown free-string categories", () => {
        const tile = contributionEntry({ ...postgres, catalog: { ...postgres.catalog, category: "totally-custom" } });
        expect(tile.category).toBe("extend");
    });

    it("appends the core host scope switches to a contributed OS pack, which cannot declare them itself", () => {
        // The grant doesn't vary by OS; a pack that could restate it could also weaken it.
        const pack: CapabilityContribution = {
            id: "windows",
            kind: "device",
            catalog: { name: "Windows PC", description: "Your Windows device", category: "devices" },
            fields: [],
            skill: "skills/windows/SKILL.md",
        };
        const keys = contributionEntry(pack).fields.map((field) => field.key);
        expect(keys).toEqual([
            "platform",
            "shell",
            "write",
            "screen",
            "control",
            "sandboxes",
            "destructive",
            "admin",
            "programs",
            "hearOutput",
            "hearMic",
            "seeCamera",
            "remoteView",
            "remoteControl",
            "remoteTerminal",
            "roots",
        ]);
    });

    // Renders the pinned discriminator, then the manifest's own answers, then the core credential pair every browser
    // tile gets (daemon-typed, never read by the agent).
    it("renders the generic browser tile's own fields, since the site comes from the form", () => {
        const generic: CapabilityContribution = {
            id: "website",
            kind: "browser",
            catalog: { name: "Browser session", description: "Sign into any site", category: "extend", icon: "globe" },
            fields: [
                { key: "homeUrl", label: "Page to open" },
                { key: "loginUrl", label: "Sign-in page", optional: true },
                { key: "purpose", label: "What you will use it for" },
            ],
            skill: "skills/website/SKILL.md",
        };
        const tile = contributionEntry(generic);
        // `identity` and `exit` are core facts (which browser, which country) that no site tile can override.
        expect(tile.fields.map((field) => field.key)).toEqual([
            "platform",
            "homeUrl",
            "loginUrl",
            "purpose",
            "username",
            "password",
            "identity",
            "exit",
        ]);
        // Offered only to an account with its own profile; one under an identity uses that identity's exit instead.
        expect(tile.fields.find((field) => field.key === "exit")?.when).toBe("!identity");
        expect(tile.fields[0]).toEqual({ key: "platform", label: "", value: "website" });
        // Optional and secret: required would demand a password from someone who signs in by hand.
        expect(tile.fields.find((field) => field.key === "password")).toMatchObject({ secret: true, optional: true });
        // No brand to borrow: it stands for whatever site the user points it at, so it carries a glyph instead.
        expect(tile.logo).toBeUndefined();
        expect(tile.icon).toBe("globe");
    });

    it("does not duplicate a credential field the browser tile declares itself", () => {
        const declaring: CapabilityContribution = {
            id: "customsite",
            kind: "browser",
            catalog: { name: "Custom", description: "Site with its own username field", category: "extend", icon: "globe" },
            fields: [{ key: "username", label: "Login handle" }],
            loginUrl: "https://example.com/login",
            homeUrl: "https://example.com/",
            skill: "skills/customsite/SKILL.md",
        };
        const keys = contributionEntry(declaring).fields.map((field) => field.key);
        expect(keys).toEqual(["platform", "username", "password", "identity", "exit"]);
        expect(contributionEntry(declaring).fields.find((field) => field.key === "username")?.label).toBe("Login handle");
    });

    it("pins no discriminator for a preset kind, whose tiles differ only in their defaults", () => {
        const preset: CapabilityContribution = {
            id: "opencode",
            kind: "agent",
            catalog: { name: "OpenCode", description: "ACP chat provider", category: "extend" },
            fields: [{ key: "command", label: "Command", default: "opencode acp" }],
        };
        expect(contributionEntry(preset).fields.map((field) => field.key)).toEqual(["command"]);
    });
});

describe("the local model tile", () => {
    const tile = CAPABILITY_CATALOG.find((entry) => entry.id === "localmodel")!;
    const field = (key: string) => tile.fields.find((entry) => entry.key === key);

    it("offers every supported window and uses the contract default", () => {
        const options = field("context")?.options ?? [];
        // Every rung the schema accepts is offered in order, with the typed escape hatch last.
        expect(options.map((option) => option.value)).toEqual([...LOCAL_MODEL_WINDOWS, "custom"]);
        expect(field("context")?.default).toBe(LOCAL_MODEL_WINDOW_DEFAULT);
    });

    // The smallest rung a full agent turn fits in, per the contract; under it, downloads and serves a useless model.
    it("defaults to a window a full agent turn fits in", () => {
        expect(Number(LOCAL_MODEL_WINDOW_DEFAULT)).toBeGreaterThanOrEqual(65_536);
    });

    // The tile offers the contract's list and nothing else: a row added there must not need a second edit here to be
    // offerable, which is the drift that let the old hand-written labels overstate two models.
    it("offers every curated model, plus the custom escape hatch last", () => {
        expect(field("model")?.options?.map((option) => option.value)).toEqual([
            ...[...LOCAL_MODELS, ...LOCAL_DECISION_MODELS].map((choice) => choice.id),
            "custom",
        ]);
        // The default is a curated row, and never the instant one: a default that downloads in a minute and cannot hold
        // a full turn is the wrong thing to hand someone who accepted the form untouched.
        expect(localModelChoice(String(field("model")?.default))?.tier).toBe("work");
    });

    // The instant rung is the small one the connect view offers first; it cannot hold a full turn, and its own label has to say
    // so wherever it is offered.
    it("marks the instant rung as quick jobs only", () => {
        const instant = field("model")?.options?.find((option) => option.value === LOCAL_MODEL_INSTANT.id);
        expect(instant?.label).toContain("quick jobs only");
    });

    it("asks for a typed window only when the rungs are declined", () => {
        const asked = (values: Record<string, string>): boolean => fieldApplies(field("contextTokens")!, values);
        expect(asked({ model: LOCAL_MODEL_INSTANT.id, context: "custom" })).toBe(true);
        expect(asked({ model: LOCAL_MODEL_INSTANT.id, context: LOCAL_MODEL_WINDOW_DEFAULT })).toBe(false);
    });

    // It holds no conversation: its window is fixed by what it is, and no loop runs on it.
    it("asks nothing about a conversation of a decision model, and prices it at its own window", () => {
        const [decider] = LOCAL_DECISION_MODELS;
        const values = { model: decider!.id, context: "custom", contextTokens: "1048576" };
        expect(["context", "contextTokens", "profile"].filter((key) => fieldApplies(field(key)!, values))).toEqual([]);
        expect(field("model")?.options?.find((option) => option.value === decider!.id)?.label).toBe("d1 2B, weights 1 GB · decisions only");
        expect(localModelMemory(values)).toEqual({ weightsGb: 1, windowGb: 0.1, totalGb: 1.1 });
    });
});

// The form and the daemon read one list of sign-ins: a choice the schema refuses is a form that can never save, and an
// arm the form never offers is a way in nobody can pick.
describe("the ssh tile", () => {
    const tile = CAPABILITY_CATALOG.find((entry) => entry.id === "ssh")!;
    const auth = tile.fields.find((field) => field.key === "auth");
    const choices = auth?.options?.map((option) => option.value) ?? [];

    it("offers every sign-in the daemon's schema accepts, and nothing else", () => {
        expect(choices.toSorted()).toEqual(SshConfigSchema.options.map((arm) => arm.shape.auth.value).toSorted());
    });

    // The one choice that never puts a private key in the browser is the one a form left untouched makes.
    it("defaults to the sandbox generating the key", () => {
        expect(auth?.default).toBe("generated");
    });

    it("asks for the one credential each sign-in's schema arm requires, as a secret", () => {
        const credentialOf = (choice: string): string[] =>
            tile.fields
                .filter((field) => field.secret === true && field.optional !== true && fieldApplies(field, { auth: choice }))
                .map((field) => field.key);
        expect(credentialOf("generated")).toEqual(["privateKey"]);
        expect(credentialOf("key")).toEqual(["privateKey"]);
        expect(credentialOf("password")).toEqual(["password"]);
    });

    // Root rights are an extra on top of any sign-in, never a requirement of one.
    it("offers an optional admin password, and whose it is, on every sign-in the schema accepts", () => {
        const admin = tile.fields.find((field) => field.key === "adminPassword");
        expect(admin?.secret === true && admin.optional === true && admin.when === undefined).toBe(true);
        const whose = tile.fields.find((field) => field.key === "adminPasswordOf");
        for (const arm of SshConfigSchema.options) {
            expect(Object.keys(arm.shape)).toEqual(expect.arrayContaining(["adminPassword", "adminPasswordOf"]));
            expect(whose?.options?.map((option) => option.value).toSorted()).toEqual([...arm.shape.adminPasswordOf.unwrap().options].toSorted());
        }
    });
});

// The extension refuses with "<switch> is switched off … Turn it on in its capability card", so every switch it
// enforces has to be on that card, under the name the refusal uses and at the default it falls back to.
describe("the browser card's switches", () => {
    const fields = coreFields("webext");

    it("are the ones the extension enforces, at the same defaults", () => {
        expect(Object.fromEntries(fields.map((field) => [field.key, field.default]))).toEqual({ ...WebExtScopesSchema.parse({}) });
    });

    it("go by the names its refusals send the reader to look for", () => {
        const switches = fields.filter((field) => field.boolean === true);
        expect(switches).toHaveLength(5);
        for (const field of switches) {
            // SAFETY: the test above holds the keys to the schema's own.
            expect(webextSwitchedOff(field.key as WebExtSwitch)).toContain(`"${field.label}"`);
        }
    });
});
