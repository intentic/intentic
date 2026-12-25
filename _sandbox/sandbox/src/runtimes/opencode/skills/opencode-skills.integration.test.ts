import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { unstubbed } from "@intentic/testing";
import type { OpenCodeListener } from "../opencode-events.js";
import { skillTracker } from "./opencode-skills.js";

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
// event stream says so when OpenCode re-reads its skills.
const server = (holds: () => readonly string[]) => {
    const answer: OpenCodeClient["skill"]["list"] = async (input) => ({
        location: { directory: input?.location?.directory ?? "" },
        data: holds().map((id) => ({ id, name: id, path: join(root, id, "SKILL.md"), content: "" })),
    });
    const list = jest.fn<OpenCodeClient["skill"]["list"]>(answer);
    const listeners = new Set<OpenCodeListener>();
    return {
        client: unstubbed<OpenCodeClient>("opencode client", { skill: unstubbed<OpenCodeClient["skill"]>("opencode client.skill", { list }) }),
        events: {
            listen: (listener: OpenCodeListener) => {
                listeners.add(listener);
                return () => void listeners.delete(listener);
            },
        },
        list,
        listening: (): number => listeners.size,
        // What OpenCode's watcher does a moment after a skill is written: once the turn has asked the first time, it
        // takes the change in and says so on the stream.
        changesAfterFirstAsk: (change: () => void): void => {
            list.mockImplementationOnce(async (input) => {
                setImmediate(() => {
                    change();
                    for (const listener of listeners) {
                        listener.event(SKILLS_UPDATED);
                    }
                });
                return answer(input);
            });
        },
    };
};

const neverRestart = (): undefined => undefined;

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

    test("a removed skill is waited for until OpenCode lets it go, and one OpenCode never lists is not waited for", async () => {
        addSkill("alpha");
        addSkill("beta");
        const held = ["alpha", "beta"];
        const fake = server(() => held);
        const tracker = skillTracker([root, join(root, "absent")], 2_000);
        await tracker.sync(fake, DIRECTORY, neverRestart);
        rmSync(join(root, "beta"), { recursive: true });
        // OpenCode skips a SKILL.md with no frontmatter, a folder without one, and a dot-folder.
        addSkill("plain", "Just text, no frontmatter.\n");
        mkdirSync(join(root, "empty"));
        addSkill(".hidden");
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
