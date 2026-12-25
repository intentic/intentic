import { mkdtempSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { defaultGit } from "@intentic/base/git";
import type { CiFeedEvent } from "@intentic/sandbox-contract/schemas/ci";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { fileAutomationsStore } from "../automations/automations-store.js";
import { fileSendersStore } from "../automations/senders-store.js";
import { memoryBlocks } from "../blocks/blocks-slice.testing.js";
import { type CapabilitiesStore, fileCapabilitiesStore } from "../capabilities/capabilities-store.js";
import type { Services } from "../composition.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { automationConfig } from "../harness/route-stores.testing.js";
import { subscribeCiFeed } from "../seams/ci-feed-bus.js";
import { createDomainEvents } from "../seams/domain-events.js";
import type { TurnStarter } from "../seams/turn-starter.js";
import { drivenBy } from "../seams/turn-starter.testing.js";
import { fileThreadSessionsStore } from "../sessions/thread-sessions.js";
import { conversationsDbPath, openConversationsDb } from "../store/conversations-db.js";
import { sqliteTurnJournal } from "../store/journals/turn-journal.js";
import { fileCiStore } from "./ci-store.js";
import { createRunsCache } from "./runs-cache.js";

// The forge accounts a suite connects, and the workspace repository whose remote lands on each.
const FORGES = {
    github: { repo: "web", remote: "https://github.com/acme/web.git", config: { provider: "github", token: "T" } },
    gitlab: { repo: "app", remote: "git@gitlab.example.com:group/app.git", config: { provider: "gitlab", url: "https://gitlab.example.com", token: "T" } },
} as const;

export interface CiWorkspace {
    readonly root: string;
    readonly capabilities: CapabilitiesStore;
    readonly ciStore: ReturnType<typeof fileCiStore>;
}

// A workspace of one repository whose remote lands on a connected forge account.
export const ciWorkspace = async (host: keyof typeof FORGES = "github"): Promise<CiWorkspace> => {
    const { repo, remote, config } = FORGES[host];
    const root = mkdtempSync(join(tmpdir(), "ci-"));
    const dir = join(root, repo);
    await mkdir(dir, { recursive: true });
    await defaultGit(dir, ["init", "--quiet"]);
    await defaultGit(dir, ["remote", "add", "origin", remote]);
    const capabilities = fileCapabilitiesStore(join(root, STATE_DIR, "config", "capabilities.json"));
    await capabilities.upsert({ id: host, kind: "cli", config });
    return { root, capabilities, ciStore: fileCiStore(join(root, STATE_DIR, "secrets", "ci.json")) };
};

// What a finished run touches on its way to a `ci` automation (`narrow` its trigger), every wake's prompt recorded.
export const ciWaking = async (
    { root, capabilities, ciStore }: CiWorkspace,
    narrow: { branch?: string; eventType?: string } = {},
    over: Partial<Services> = {},
): Promise<{ readonly services: Services; readonly prompts: string[] }> => {
    const automations = fileAutomationsStore(join(root, STATE_DIR, "config", "automations.json"), join(root, STATE_DIR, "records", "automation-runs.json"));
    await automations.upsert(automationConfig("ci", { trigger: { kind: "listener", provider: "ci", ...narrow }, prompt: "handle ci" }));
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        capabilities,
        automations,
        config: unstubbed<Services["config"]>("config", { historyRoot: join(root, "history"), extensionsDir: join(root, "builtin") }),
        files: unstubbed<Services["files"]>("files", { read: (path: string) => readFile(path, "utf8").catch(() => undefined) }),
        ciStore,
        ciRuns: createRunsCache(60_000),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        guardrails: guardrailsAt(),
        threadSessions: fileThreadSessionsStore(join(root, STATE_DIR, "records", "thread-sessions.json"), () => false),
        senders: fileSendersStore(join(root, STATE_DIR, "records", "senders.json")),
        blocks: memoryBlocks(),
        turnJournal: sqliteTurnJournal(openConversationsDb(conversationsDbPath(root))),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { read: async () => [], append: async () => {} }),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {}, list: async () => [] }),
        ...memoryFleet(),
        events: createDomainEvents(() => {}),
        logger: unstubbed<Services["logger"]>("logger", { error: () => {}, warn: () => {}, info: () => {} }),
        ...over,
    });
    const prompts: string[] = [];
    const wake: TurnStarter["stream"] = async function* (input) {
        prompts.push(input.prompt);
        yield { kind: "done" } as never;
    };
    return { services: drivenBy(services, wake), prompts };
};

// What a program reading GET /ci/feed hears (feed/ci-feed.ts), every frame since the suite began; a test empties it.
export const heardCiFeed = (): CiFeedEvent[] => {
    const heard: CiFeedEvent[] = [];
    subscribeCiFeed((event) => void heard.push(event));
    return heard;
};
