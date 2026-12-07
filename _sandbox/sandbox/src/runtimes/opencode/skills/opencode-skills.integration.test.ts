import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { unstubbed } from "@intentic/testing";
import { createOpenCodeService, type OpenCodeService } from "../opencode.js";
import type { OpenCodeListener } from "../opencode-events.js";
import type { SpawnServer } from "../opencode-serve.js";
import { eventSubscription } from "../testing/opencode-events.testing.js";
import { readSkillListing, skillExpectation, skillsChanged, skillsHeld, skillTracker } from "./opencode-skills.js";

// The decision a turn on the shared server makes about its skills: wait for OpenCode only when the roots changed since
// its directory last ran, and restart only an idle server whose watcher never caught up.

const DIRECTORY = "/visible/conversation";

let root = "";
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "opencode-skills-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const addSkill = (name: string, text = `---\nname: ${name}\ndescription: ${name} things\n---\n\nDo it.\n`): string => {
    mkdirSync(join(root, name), { recursive: true });
    const path = join(root, name, "SKILL.md");
    writeFileSync(path, text);
    return path;
};

const SKILLS_UPDATED: OpenCodeEvent = { id: "evt_skills", created: 0, type: "skill.updated", location: { directory: DIRECTORY }, data: {} };

// A server whose skill listing answers what the test says OpenCode holds, counting every time it is asked, and whose
// event stream says so when OpenCode re-reads its skills (`rescan`): its own listeners, or `emit` where the test hands
// the event to a whole stand-in stream.
const server = (holds: () => readonly string[], emit?: (event: OpenCodeEvent) => void) => {
    const answer: OpenCodeClient["skill"]["list"] = async (input) => ({
        location: { directory: input?.location?.directory ?? "" },
        data: holds().map((id) => ({ id, name: id, path: join(root, id, "SKILL.md"), content: "" })),
    });
    const list = jest.fn<OpenCodeClient["skill"]["list"]>(answer);
    const listeners = new Set<OpenCodeListener>();
    const rescan = (): void => {
        if (emit !== undefined) {
            emit(SKILLS_UPDATED);
            return;
        }
        for (const listener of listeners) {
            listener.event(SKILLS_UPDATED);
        }
    };
    return {
        client: unstubbed<OpenCodeClient>("opencode client", { skill: unstubbed<OpenCodeClient["skill"]>("opencode client.skill", { list }) }),
        events: {
            listen: (listener: OpenCodeListener) => {
                listeners.add(listener);
                return () => void listeners.delete(listener);
            },
        },
        list,
        rescan,
        listening: (): number => listeners.size,
        // What OpenCode's watcher does a moment after a skill is written: once the turn has asked the first time, it
        // takes the change in and says so on the stream.
        changesAfterFirstAsk: (change: () => void): void => {
            list.mockImplementationOnce(async (input) => {
                setImmediate(() => {
                    change();
                    rescan();
                });
                return answer(input);
            });
        },
    };
};

const neverRestart = (): undefined => undefined;

describe("skill listing", () => {
    test("an added, removed or rewritten skill changes the fingerprint; an untouched root does not", async () => {
        addSkill("alpha");
        const first = await readSkillListing([root]);
        expect(skillsChanged(first, await readSkillListing([root]))).toBe(false);
        addSkill("beta");
        const added = await readSkillListing([root]);
        expect(skillsChanged(first, added)).toBe(true);
        addSkill("beta", "---\nname: beta\ndescription: a longer description now\n---\n");
        expect(skillsChanged(added, await readSkillListing([root]))).toBe(true);
        rmSync(join(root, "beta"), { recursive: true });
        expect(skillsChanged(added, await readSkillListing([root]))).toBe(true);
    });

    test("only folders holding a SKILL.md count, dot-folders are skipped, and a missing root holds none", async () => {
        addSkill("alpha");
        mkdirSync(join(root, "empty"));
        addSkill(".hidden");
        const listing = await readSkillListing([root, join(root, "absent")]);
        expect(listing.entries.map((entry) => entry.id)).toEqual(["alpha"]);
    });

    test("only what changed is expected: a new skill with frontmatter by id, and a removed one let go", async () => {
        addSkill("alpha");
        const gonePath = addSkill("gone");
        const before = await readSkillListing([root]);
        rmSync(join(root, "gone"), { recursive: true });
        addSkill("beta");
        // OpenCode skips a SKILL.md with no frontmatter, so it is not waited for.
        addSkill("plain", "Just text, no frontmatter.\n");
        const want = await skillExpectation(before, await readSkillListing([root]));
        expect([...want.ids]).toEqual(["beta"]);
        expect([...want.gone]).toEqual([gonePath]);
        const listed = (ids: readonly string[]) => ids.map((id) => ({ id, path: join(root, id, "SKILL.md") }));
        expect(skillsHeld(listed(["beta"]), want)).toBe(true);
        expect(skillsHeld(listed(["beta", "gone"]), want)).toBe(false);
        expect(skillsHeld(listed(["alpha"]), want)).toBe(false);
    });
});

describe("skill tracker", () => {
    test("a directory's first turn and an unchanged listing ask OpenCode nothing; a skill added since is waited for", async () => {
        addSkill("alpha");
        const held = ["alpha"];
        const fake = server(() => held);
        const tracker = skillTracker([root], 2_000);
        // A fresh location reads every root as it starts, and the turn's prompt waits for it.
        await tracker.sync(fake, DIRECTORY, neverRestart);
        await tracker.sync(fake, DIRECTORY, neverRestart);
        expect(fake.list).not.toHaveBeenCalled();

        addSkill("beta");
        fake.changesAfterFirstAsk(() => held.push("beta"));
        await tracker.sync(fake, DIRECTORY, neverRestart);
        expect(held).toEqual(["alpha", "beta"]);
        // Asked once, then once more when OpenCode said it re-read its skills; nothing between.
        expect(fake.list).toHaveBeenCalledTimes(2);
        expect(fake.list.mock.calls.every(([input]) => input?.location?.directory === DIRECTORY)).toBe(true);
        expect(fake.listening()).toBe(0);
    });

    test("a removed skill is waited for until OpenCode lets it go", async () => {
        addSkill("alpha");
        addSkill("beta");
        const held = ["alpha", "beta"];
        const fake = server(() => held);
        const tracker = skillTracker([root], 2_000);
        await tracker.sync(fake, DIRECTORY, neverRestart);
        rmSync(join(root, "beta"), { recursive: true });
        fake.changesAfterFirstAsk(() => held.pop());
        await tracker.sync(fake, DIRECTORY, neverRestart);
        expect(held).toEqual(["alpha"]);
        expect(fake.list).toHaveBeenCalledTimes(2);
    });

    test("each directory is its own OpenCode location, so a change one has seen is still checked in another", async () => {
        addSkill("alpha");
        const fake = server(() => ["alpha", "beta"]);
        const tracker = skillTracker([root], 2_000);
        await tracker.sync(fake, DIRECTORY, neverRestart);
        await tracker.sync(fake, "/visible/other", neverRestart);
        addSkill("beta");
        await tracker.sync(fake, DIRECTORY, neverRestart);
        await tracker.sync(fake, "/visible/other", neverRestart);
        expect(fake.list.mock.calls.map(([input]) => input?.location?.directory)).toEqual([DIRECTORY, "/visible/other"]);
    });

    test("a watcher that never catches up restarts an idle server, and that listing is not waited on again", async () => {
        addSkill("alpha");
        const stale = server(() => ["alpha"]);
        const fresh = server(() => []);
        const restart = jest.fn(() => Promise.resolve(stale));
        const tracker = skillTracker([root], 100);
        await tracker.sync(stale, DIRECTORY, restart);
        addSkill("beta");
        restart.mockImplementation(() => Promise.resolve(fresh));

        expect(await tracker.sync(stale, DIRECTORY, restart)).toBe(fresh);
        expect(restart).toHaveBeenCalledTimes(1);
        // The fresh server's location reads the roots as it starts: nothing is asked of it.
        expect(fresh.list).not.toHaveBeenCalled();
        expect(await tracker.sync(fresh, DIRECTORY, restart)).toBe(fresh);
        expect(restart).toHaveBeenCalledTimes(1);
        expect(fresh.list).not.toHaveBeenCalled();
    });

    test("a busy server is never restarted for its skills: the turn goes ahead on it, once", async () => {
        addSkill("alpha");
        const stale = server(() => ["alpha"]);
        const busy = jest.fn(neverRestart);
        const tracker = skillTracker([root], 100);
        await tracker.sync(stale, DIRECTORY, busy);
        addSkill("beta");
        expect(await tracker.sync(stale, DIRECTORY, busy)).toBe(stale);
        expect(busy).toHaveBeenCalledTimes(1);
        const asked = stale.list.mock.calls.length;
        await tracker.sync(stale, DIRECTORY, busy);
        expect(stale.list).toHaveBeenCalledTimes(asked);
    });

    test("a listing OpenCode cannot answer lets the turn go ahead without a wait or a restart", async () => {
        const list = jest.fn<OpenCodeClient["skill"]["list"]>(async () => {
            throw new Error("no such route");
        });
        const broken = {
            client: unstubbed<OpenCodeClient>("opencode client", { skill: unstubbed<OpenCodeClient["skill"]>("opencode client.skill", { list }) }),
            events: server(() => []).events,
        };
        const restart = jest.fn(() => Promise.resolve(broken));
        const tracker = skillTracker([root], 2_000);
        await tracker.sync(broken, DIRECTORY, restart);
        addSkill("alpha");
        expect(await tracker.sync(broken, DIRECTORY, restart)).toBe(broken);
        expect(list).toHaveBeenCalledTimes(1);
        expect(restart).not.toHaveBeenCalled();
    });

    test("a forgotten server's directories start afresh, and with no skill roots nothing is read or asked", async () => {
        addSkill("alpha");
        const fake = server(() => []);
        const tracker = skillTracker([root], 2_000);
        await tracker.sync(fake, DIRECTORY, neverRestart);
        tracker.forget();
        addSkill("beta");
        await tracker.sync(fake, DIRECTORY, neverRestart);
        await skillTracker(undefined).sync(fake, DIRECTORY, neverRestart);
        expect(fake.list).not.toHaveBeenCalled();
    });
});

// The same decision taken by the shared service's acquisitions, over stand-in servers: each spawn is one whose stream
// connects at once and whose skill listing holds what the test pushes.
describe("the shared service", () => {
    const GROK = { providerID: "xai", modelID: "grok-4" };
    const services: OpenCodeService[] = [];
    afterEach(async () => {
        await Promise.all(services.splice(0).map((service) => service.stop()));
    });

    // A server-wide stream that connects at once, then carries what the test pushes until it is closed.
    const stream = () => {
        const queue: OpenCodeEvent[] = [{ id: "evt_connected", type: "server.connected", data: {} }];
        let wake = (): void => {};
        return {
            subscribe: eventSubscription((options) =>
                (async function* (): AsyncGenerator<OpenCodeEvent> {
                    const signal = options?.signal;
                    signal?.addEventListener("abort", () => wake());
                    for (;;) {
                        if (signal?.aborted === true) {
                            return;
                        }
                        const next = queue.shift();
                        if (next !== undefined) {
                            yield next;
                            continue;
                        }
                        await new Promise<void>((resolve) => (wake = resolve));
                    }
                })(),
            ),
            push: (event: OpenCodeEvent): void => {
                queue.push(event);
                wake();
            },
        };
    };

    const runtime = (syncMs: number) => {
        const servers: {
            readonly url: string;
            readonly held: string[];
            readonly fake: ReturnType<typeof server>;
            readonly subscribe: OpenCodeClient["event"]["subscribe"];
            closes: number;
        }[] = [];
        const spawnServer = jest.fn<SpawnServer>(async () => {
            const held: string[] = [];
            const events = stream();
            const entry = {
                url: `http://127.0.0.1:${String(4300 + servers.length)}`,
                held,
                fake: server(() => held, events.push),
                subscribe: events.subscribe,
                closes: 0,
            };
            servers.push(entry);
            return {
                url: entry.url,
                headers: {},
                process: undefined,
                close: () => {
                    entry.closes += 1;
                },
                onExit: () => {},
            };
        });
        const service = createOpenCodeService(join(root, "xdg"), {
            skills: [root],
            skillSyncMs: syncMs,
            idleStopMs: 0,
            spawnServer,
            makeClient: ({ url }) => {
                const entry = servers.find((candidate) => candidate.url === url);
                if (entry === undefined) {
                    throw new Error(`no stand-in server listens on ${url}`);
                }
                return { ...entry.fake.client, event: unstubbed<OpenCodeClient["event"]>("opencode client.event", { subscribe: entry.subscribe }) };
            },
        });
        services.push(service);
        return { service, servers, spawnServer };
    };

    test("a turn waits until its directory lists a skill added since its last turn, on the same warm server", async () => {
        addSkill("alpha");
        const fake = runtime(2_000);
        // A directory's first turn, and one whose roots are unchanged, ask OpenCode nothing.
        (await fake.service.acquire(GROK, DIRECTORY)).release();
        (await fake.service.acquire(GROK, DIRECTORY)).release();
        const first = fake.servers[0];
        expect(first?.fake.list).not.toHaveBeenCalled();

        addSkill("beta");
        first?.fake.changesAfterFirstAsk(() => first.held.push("beta"));
        const lease = await fake.service.acquire(GROK, DIRECTORY);
        expect(first?.held).toEqual(["beta"]);
        // Heard on the server's own stream, which every turn on it shares.
        expect(first?.fake.list).toHaveBeenCalledTimes(2);
        expect(fake.spawnServer).toHaveBeenCalledTimes(1);
        lease.release();
    });

    test("a watcher that never lists it leaves a busy server running its other turns, and restarts an idle one", async () => {
        addSkill("alpha");
        const fake = runtime(50);
        (await fake.service.acquire(GROK, DIRECTORY)).release();

        addSkill("beta");
        const other = await fake.service.acquire(GROK);
        (await fake.service.acquire(GROK, DIRECTORY)).release();
        other.release();
        expect(fake.spawnServer).toHaveBeenCalledTimes(1);

        addSkill("gamma");
        (await fake.service.acquire(GROK, DIRECTORY)).release();
        expect(fake.spawnServer).toHaveBeenCalledTimes(2);
        expect(fake.servers.map((entry) => entry.closes)).toEqual([1, 0]);
        // The fresh server's location reads the roots as it starts.
        (await fake.service.acquire(GROK, DIRECTORY)).release();
        expect(fake.spawnServer).toHaveBeenCalledTimes(2);
        expect(fake.servers[1]?.fake.list).not.toHaveBeenCalled();
    });
});
