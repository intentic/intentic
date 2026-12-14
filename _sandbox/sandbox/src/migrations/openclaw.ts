import { parseEnv } from "node:util";
import { asZone } from "@intentic/sandbox-contract/time/zone";
import { z } from "zod";
import {
    asArray,
    asRecord,
    asString,
    automationPlanner,
    clipped,
    type Files,
    idPool,
    planMcpEntry,
    planSkillFiles,
    type PlannedItem,
    PROVIDER_HINTS,
    secretPlanner,
    type SourcePlan,
    text,
} from "./adapter-shared.js";
import { parseJson5ish } from "./json5ish.js";
import { parseJsonOr } from "@intentic/base/json";

// Reads `~/.openclaw` into a migration plan: pure, translate judgment-free, refuse by name, never throw. The workspace
// path is relocatable (`agents.defaults.workspace`); an archive missing it gets a needs-action rather than guessing at
// a sibling folder.

const WS = "workspace/";

// Where each OpenClaw agent keeps its provider credentials, relative to `~/.openclaw`.
export const AUTH_PROFILES_PATH = /^agents\/[^/]+\/agent\/auth-profiles\.json$/;

// One API key an auth profile holds: the profile's own name, the provider it is for, and the key.
export interface ProfileKey {
    readonly profile: string;
    readonly provider: string;
    readonly key: string;
}

// One auth profile, as far as this reads it: a key, a login, or neither. A profile of another shape is skipped.
const AuthProfileSchema = z.object({
    type: z.string().optional(),
    provider: z.string().optional(),
    key: z.string().optional(),
    apiKey: z.string().optional(),
    api_key: z.string().optional(),
    access_token: z.string().optional(),
    refresh_token: z.string().optional(),
    oauth: z.unknown().optional(),
});
type AuthProfile = z.infer<typeof AuthProfileSchema>;
const ProfilesSchema = z.record(z.string(), z.unknown());

// A profile's API key: only an `api_key` profile (or an untyped one) holds one to take, whatever its other fields say,
// spelled `key`, `apiKey` or `api_key`.
const profileKey = (profile: AuthProfile): string | undefined =>
    profile.type === undefined || profile.type === "api_key" ? (asString(profile.key) ?? asString(profile.apiKey) ?? asString(profile.api_key)) : undefined;

// Whether a profile is a login rather than a key: typed as one, or carrying its tokens.
const holdsLogin = (profile: AuthProfile): boolean =>
    profile.type === "oauth" ||
    profile.type === "token" ||
    asString(profile.access_token) !== undefined ||
    asString(profile.refresh_token) !== undefined ||
    profile.oauth !== undefined;

// An auth-profiles.json read into its API keys and the profiles that hold OAuth instead, both sorted by profile; undefined
// when it is not JSON. Accepts a nested `{profiles: {...}}` shape or a flat one. The provider is the profile's own
// `provider`, else the name before its colon (`anthropic:default`).
export const openclawProfileKeys = (raw: string): { readonly keys: readonly ProfileKey[]; readonly oauth: readonly string[] } | undefined => {
    const json = parseJsonOr(raw, undefined);
    if (json === undefined) {
        // Not JSON is the answer itself, which the plan words as a refused line.
        return undefined;
    }
    const file: z.infer<typeof ProfilesSchema> = ProfilesSchema.safeParse(json).data ?? {};
    const keys: ProfileKey[] = [];
    const oauth: string[] = [];
    for (const [name, entry] of Object.entries(ProfilesSchema.safeParse(file["profiles"]).data ?? file).toSorted(([left], [right]) => left.localeCompare(right))) {
        const profile = AuthProfileSchema.safeParse(entry).data;
        const key = profile === undefined ? undefined : profileKey(profile);
        if (key !== undefined) {
            keys.push({ profile: name, provider: asString(profile?.provider) ?? name.split(":")[0] ?? name, key });
        }
        if (profile !== undefined && holdsLogin(profile)) {
            oauth.push(name);
        }
    }
    return { keys, oauth };
};

export const detectOpenclaw = (files: Files): boolean =>
    files.has("openclaw.json") &&
    (files.has(".env") || [...files.keys()].some((path) => path.startsWith(WS) || path.startsWith("cron/") || path.startsWith("skills/")));

// A source zone this machine's ICU cannot resolve, collected so the arrival card can name it. A zone it CAN resolve
// needs no note: it rides along on the automation, and the job keeps the hours it ran at.
const noteUnknownZone = (seen: Set<string>, tz: string | undefined): void => {
    if (tz !== undefined && asZone(tz) === undefined) {
        seen.add(tz);
    }
};

// "30m" / "2h" / "1d" → ms. Undefined for anything else, the caller words the fallback.
const durationMs = (raw: string): number | undefined => {
    const match = raw.match(/^(\d+)\s*(s|m|h|d)$/);
    if (match === null) {
        return undefined;
    }
    const scale = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as "s" | "m" | "h" | "d"];
    return Number(match[1]) * scale;
};

// Converts ms to a cron line only where cron expresses it; refuses instead of approximating an odd interval.
const everyCron = (ms: number): string | undefined => {
    if (ms < 60_000 || ms % 60_000 !== 0) {
        return undefined;
    }
    const minutes = ms / 60_000;
    if (minutes < 60) {
        return `*/${minutes} * * * *`;
    }
    if (minutes % 60 !== 0) {
        return undefined;
    }
    const hours = minutes / 60;
    if (hours < 24) {
        return `0 */${hours} * * *`;
    }
    return hours === 24 ? `0 0 * * *` : undefined;
};

export const planOpenclaw = (files: Files): SourcePlan => {
    const planned: PlannedItem[] = [];
    const refused: string[] = [];
    const needsAction: { subject: string; detail: string }[] = [];

    const config = ((): Record<string, unknown> => {
        const raw = text(files, "openclaw.json");
        if (raw === undefined) {
            return {};
        }
        const parsed = asRecord(parseJson5ish(raw));
        if (parsed === undefined) {
            refused.push("openclaw.json (hand-edited beyond what this reader accepts: items that live in it were skipped)");
            return {};
        }
        return parsed;
    })();
    const defaults = asRecord(asRecord(config["agents"])?.["defaults"]) ?? {};

    // Memory: bootstrap files each get their own fence; daily logs are tail-merged and kept as files too.
    const fenced = (id: string, label: string, heading: string, body: string, detail?: string): void => {
        planned.push({
            item: { id: `memory:${id}`, group: "memory", label, ...(detail === undefined ? {} : { detail }), recommended: true, secrets: [] },
            apply: { target: "memory", fence: `intentic:imported-openclaw:${id}`, body: `## ${heading}\n\n${clipped(body.trim())}` },
        });
    };
    const soul = text(files, `${WS}SOUL.md`);
    if (soul !== undefined && soul.trim() !== "") {
        fenced(
            "soul",
            "Personality: SOUL.md",
            "Imported personality (OpenClaw SOUL.md)",
            soul,
            "Merged into the agent's memory files as standing context. Make it a role later if the agent should act as this character.",
        );
    }
    const identity = text(files, `${WS}IDENTITY.md`);
    if (identity !== undefined && identity.trim() !== "") {
        fenced("identity", "Identity: IDENTITY.md", "Imported identity (OpenClaw IDENTITY.md)", identity);
    }
    const agentsNotes = text(files, `${WS}AGENTS.md`);
    if (agentsNotes !== undefined && agentsNotes.trim() !== "") {
        fenced("agents", "Operating notes: AGENTS.md", "Imported operating notes (OpenClaw AGENTS.md)", agentsNotes);
    }
    // USER.md, MEMORY.md and the newest 14 daily logs load every turn; the rest lands in imports/ only.
    const dailies = [...files.keys()]
        .filter((path) => path.startsWith(`${WS}memory/`) && path.endsWith(".md"))
        .toSorted((left, right) => right.localeCompare(left));
    const RECENT_DAILIES = 14;
    const curated = [`${WS}USER.md`, `${WS}MEMORY.md`, ...dailies.slice(0, RECENT_DAILIES).toReversed()]
        .map((path) => ({ path: path.slice(WS.length), body: (text(files, path) ?? "").trim() }))
        .filter((section) => section.body !== "")
        .map((section) => `### ${section.path}\n\n${clipped(section.body)}`);
    if (curated.length > 0) {
        planned.push({
            item: {
                id: "memory:memories",
                group: "memory",
                label: `Long-term memory, ${curated.length} file${curated.length === 1 ? "" : "s"}`,
                ...(dailies.length > RECENT_DAILIES ? { detail: `The newest ${RECENT_DAILIES} daily notes; the full diary rides along below.` } : {}),
                recommended: true,
                secrets: [],
            },
            apply: { target: "memory", fence: "intentic:imported-openclaw:memory", body: `## Imported memory (OpenClaw)\n\n${curated.join("\n\n")}` },
        });
    }
    if (dailies.length > 0) {
        planned.push({
            item: {
                id: "file:memory-diary",
                group: "files",
                label: `Daily memory notes, ${dailies.length} file${dailies.length === 1 ? "" : "s"}`,
                detail: "Lands in imports/openclaw/memory/ for the agent to search, without loading every turn.",
                recommended: true,
                secrets: [],
            },
            apply: {
                target: "file",
                files: dailies.toReversed().map((path) => ({
                    relPath: `imports/openclaw/memory/${path.slice(`${WS}memory/`.length)}`,
                    content: files.get(path) ?? Buffer.alloc(0),
                })),
            },
        });
    }

    // Workspace skills outrank managed skills, matching the source's precedence.
    const takenSkills = new Set<string>();
    planned.push(...planSkillFiles(files, `${WS}skills/`, "OpenClaw", takenSkills, refused));
    planned.push(...planSkillFiles(files, "skills/", "OpenClaw", takenSkills, refused));

    // Secrets come from .env, the config's env section, inline channel tokens, and auth-profile API keys.
    const secrets = secretPlanner(planned, refused, ["OPENCLAW_"]);
    const envRaw = text(files, ".env");
    if (envRaw !== undefined) {
        for (const [key, value] of Object.entries({ ...parseEnv(envRaw) } as Record<string, string>).toSorted(([left], [right]) =>
            left.localeCompare(right),
        )) {
            secrets.plan(key, value, ".env");
        }
    }
    const envSection = asRecord(config["env"]) ?? {};
    for (const [key, value] of Object.entries(asRecord(envSection["vars"]) ?? envSection).toSorted(([left], [right]) => left.localeCompare(right))) {
        const literal = asString(value);
        if (literal !== undefined) {
            secrets.plan(key, literal, "openclaw.json env");
        }
    }
    const CHANNEL_TOKEN_KEYS = ["botToken", "token", "appToken", "authToken", "signingSecret"] as const;
    const channels = asRecord(config["channels"]) ?? {};
    for (const [channel, entry] of Object.entries(channels).toSorted(([left], [right]) => left.localeCompare(right))) {
        const record = asRecord(entry);
        for (const key of CHANNEL_TOKEN_KEYS) {
            const value = asString(record?.[key]);
            if (value !== undefined) {
                secrets.plan(
                    `${channel.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}_${key.replaceAll(/([A-Z])/g, "_$1").toUpperCase()}`,
                    value,
                    `openclaw.json channels.${channel}`,
                );
            }
        }
    }
    for (const path of [...files.keys()].filter((candidate) => AUTH_PROFILES_PATH.test(candidate)).toSorted()) {
        const profiles = openclawProfileKeys(text(files, path) ?? "");
        if (profiles === undefined) {
            refused.push(`${path} (not readable as JSON)`);
            continue;
        }
        for (const entry of profiles.keys) {
            secrets.plan(`${entry.profile.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}_API_KEY`, entry.key, path);
        }
        for (const profile of profiles.oauth) {
            refused.push(`${path}: ${profile} OAuth tokens (bound to that install, sign in fresh here)`);
        }
    }

    const capabilityId = idPool();
    const mcpSection = asRecord(config["mcp"]) ?? {};
    for (const [name, entry] of Object.entries(asRecord(mcpSection["servers"]) ?? mcpSection).toSorted(([left], [right]) =>
        left.localeCompare(right),
    )) {
        const server = asRecord(entry);
        if (server !== undefined) {
            planMcpEntry(name, server, `openclaw.json: mcp.${name}`, capabilityId, { planned, refused, needsAction });
        }
    }

    // Cron jobs, plus the heartbeat file as one more scheduled prompt.
    const planCron = automationPlanner("openclaw", planned, refused);
    const unknownZones = new Set<string>();
    for (const path of [...files.keys()].filter((candidate) => candidate.startsWith("cron/") && candidate.endsWith(".json")).toSorted()) {
        const parsed = ((): unknown => {
            try {
                return JSON.parse(text(files, path) ?? "");
            } catch {
                refused.push(`${path} (not readable as JSON)`);
                return undefined;
            }
        })();
        const jobs = asArray(parsed) ?? asArray(asRecord(parsed)?.["jobs"]) ?? (asRecord(parsed) === undefined ? [] : [parsed]);
        for (const [index, job] of jobs.entries()) {
            const record = asRecord(job);
            if (record === undefined) {
                continue;
            }
            const jobName = asString(record["name"]) ?? asString(record["id"]) ?? `job-${index + 1}`;
            const schedule = asRecord(record["schedule"]);
            const prompt = asString(asRecord(record["payload"])?.["message"]) ?? asString(record["message"]) ?? asString(record["prompt"]);
            if (schedule === undefined || prompt === undefined) {
                continue;
            }
            const kind = asString(schedule["kind"]);
            if (kind === "at") {
                refused.push(`${path}: "${jobName}" (a one-time job, recreate it here if it is still wanted)`);
                continue;
            }
            const cron = ((): string | undefined => {
                if (kind === "every") {
                    const ms = typeof schedule["everyMs"] === "number" ? schedule["everyMs"] : durationMs(asString(schedule["every"]) ?? "");
                    return ms === undefined ? undefined : everyCron(ms);
                }
                return asString(schedule["expr"]) ?? asString(schedule["cron"]);
            })();
            if (cron === undefined) {
                refused.push(`${path}: "${jobName}" (its interval has no clean cron spelling, recreate it by hand)`);
                continue;
            }
            // Carried through rather than noted for the owner to reapply by hand: an automation stores the zone its
            // cron is meant in, so a job that ran at 09:00 in Tokyo still runs at 09:00 in Tokyo here. Only an id ICU
            // cannot resolve is worth raising, and that one is raised by name.
            const tz = asString(schedule["tz"]);
            noteUnknownZone(unknownZones, tz);
            planCron(jobName, record, path, { cron, prompt, ...(tz === undefined ? {} : { tz }) });
        }
    }
    if (unknownZones.size > 0) {
        needsAction.push({
            subject: "Check automation hours",
            detail: `These jobs named a timezone this machine does not recognise: ${[...unknownZones].join(", ")}. They now follow this sandbox's own clock, so set the hours on their cards if that is not what you want.`,
        });
    }
    const heartbeat = text(files, `${WS}HEARTBEAT.md`);
    if (heartbeat !== undefined && heartbeat.trim() !== "") {
        const every = asString(asRecord(defaults["heartbeat"])?.["every"]);
        const ms = every === undefined ? undefined : durationMs(every);
        const cron = (ms === undefined ? undefined : everyCron(ms)) ?? "0 * * * *";
        planCron("heartbeat", { name: "heartbeat" }, `${WS}HEARTBEAT.md`, { cron, prompt: heartbeat.trim() });
    }

    // Loose workspace notes land under imports/; BOOTSTRAP.md is skipped as a one-time ritual.
    const HANDLED = new Set(["SOUL.md", "IDENTITY.md", "USER.md", "MEMORY.md", "AGENTS.md", "HEARTBEAT.md", "BOOTSTRAP.md"]);
    for (const path of [...files.keys()]
        .filter((candidate) => candidate.startsWith(WS) && candidate.endsWith(".md") && !candidate.slice(WS.length).includes("/"))
        .toSorted()) {
        const name = path.slice(WS.length);
        const content = files.get(path);
        if (HANDLED.has(name) || content === undefined || content.toString("utf8").trim() === "") {
            continue;
        }
        planned.push({
            item: {
                id: `file:${name}`,
                group: "files",
                label: `Note, ${name}`,
                detail: `Lands in imports/openclaw/${name}.`,
                recommended: true,
                secrets: [],
            },
            apply: { target: "file", files: [{ relPath: `imports/openclaw/${name}`, content }] },
        });
    }

    for (const [channel, entry] of Object.entries(channels).toSorted(([left], [right]) => left.localeCompare(right))) {
        if (asRecord(entry)?.["enabled"] !== true) {
            continue;
        }
        const tokenKey = `${channel.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}_BOT_TOKEN`;
        needsAction.push({
            subject: `Reconnect ${channel}`,
            detail:
                channel === "whatsapp"
                    ? "Install the WhatsApp extension, then pair WhatsApp again from its card: pairing state desynchronizes when copied, which is why none of it travels."
                    : `You had ${channel} wired into OpenClaw's gateway. Add the ${channel} connector from the capabilities grid${
                          secrets.has(tokenKey) ? `, its token rides along as the ${tokenKey} secret when you tick it` : ""
                      }.`,
        });
    }
    const primary = asString(asRecord(defaults["model"])?.["primary"]);
    if (primary !== undefined) {
        const provider = primary.split("/")[0] ?? "";
        needsAction.push({
            subject: "Pick your model provider",
            detail: `OpenClaw ran on ${primary}, ${
                PROVIDER_HINTS[provider.toLowerCase()] ?? "point a custom model endpoint at it, or pick a native provider"
            }. Provider logins never travel in a migration.`,
        });
    }
    if ((asArray(asRecord(defaults["model"])?.["fallbacks"]) ?? []).length > 0) {
        refused.push("openclaw.json: model fallbacks (no equivalent here, the chat picker and automations pin models per use instead)");
    }
    const workspacePath = asString(defaults["workspace"]);
    const workspacePacked = [...files.keys()].some((path) => path.startsWith(WS));
    if (!workspacePacked && workspacePath !== undefined) {
        needsAction.push({
            subject: "Pack your workspace too",
            detail: `The config points the agent's workspace at ${workspacePath}, which is not in this archive. Copy that folder to ~/.openclaw/workspace and pack again to bring its memory, skills and notes.`,
        });
    }
    if (config["hooks"] !== undefined) {
        refused.push("openclaw.json: hooks (webhook endpoints, recreate the ones still wanted as event-trigger automations here)");
    }
    refused.push("openclaw.json (translated into the items above, not copied: it can hold inline tokens)");

    return { planned, refused: refused.toSorted((left, right) => left.localeCompare(right)), needsAction };
};
