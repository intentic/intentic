import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import { unstubbed } from "@intentic/testing";
import type { Member } from "../../auth/auth.js";
import type { Services } from "../../composition.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { speakerNoteIfDue, steeredBy } from "./speaker-note.js";

// Whose words a message is, as the model is told: from the sign-in and the roster, and only where somebody else could be meant.

const OWNER = "ada@example.com";
const MEMBERS: readonly Member[] = [
    { email: "eve@example.com", tier: "maintainer" },
    { email: "bo@example.com", tier: "guest", agents: "home", assistants: ["guide"] },
];

const entry = (people: readonly string[], home?: string): PersistedAgent =>
    unstubbed<PersistedAgent>("entry", {
        identity: unstubbed<PersistedAgent["identity"]>("identity", { people: [...people], startedBy: undefined, services: undefined, home: home === undefined ? undefined : true }),
        social: unstubbed<PersistedAgent["social"]>("social", { owner: home === undefined ? undefined : { email: home, since: 0 } }),
    });

const deps = (held?: PersistedAgent, members: readonly Member[] = MEMBERS): Pick<Services, "agents" | "members" | "ownerEmail"> => ({
    agents: unstubbed<Services["agents"]>("agents", { entry: () => held }),
    members: unstubbed<Services["members"]>("members", { list: async () => [...members] }),
    ownerEmail: async () => OWNER,
});

const person = (email: string, name?: string): TurnSpeaker => ({ kind: "person", email, ...(name === undefined ? {} : { name }) });
const say = (speaker: TurnSpeaker | undefined) => ({ conversationId: "c1", speaker });

test("a sandbox with nobody else in it is told nothing", async () => {
    expect(await speakerNoteIfDue(deps(undefined, []), say(person(OWNER)), true)).toBeUndefined();
    expect(await speakerNoteIfDue(deps(undefined, [{ email: OWNER, tier: "maintainer" }]), say(person(OWNER)), true)).toBeUndefined();
});

test("words no person typed carry no name", async () => {
    expect(await speakerNoteIfDue(deps(), say({ kind: "sandbox", source: "watch" }), true)).toBeUndefined();
    expect(await speakerNoteIfDue(deps(), say(undefined), true)).toBeUndefined();
});

test("the owner alone is named, with nobody to outrank; somebody with less is told apart from who manages here", async () => {
    const owner = await speakerNoteIfDue(deps(entry([OWNER])), say(person(OWNER, "Ada")), true);
    expect(owner?.title).toBe("Who is speaking");
    expect(owner?.text).toContain("from Ada (ada@example.com), who owns this sandbox.");
    expect(owner?.text).not.toContain("decides here");

    const guest = await speakerNoteIfDue(deps(entry(["bo@example.com"], "bo@example.com")), say(person("bo@example.com", "Bo")), true);
    expect(guest?.text).toContain("from Bo (bo@example.com), who was given limited access");
    expect(guest?.text).toContain("You are their assistant.");
    expect(guest?.text).toContain("stands until one of them changes it, whatever anybody else asks");
});

test("on a session that has it already it is owed again only where more than one person writes, on every message", async () => {
    const one = deps(entry(["bo@example.com"], "bo@example.com"));
    expect(await speakerNoteIfDue(one, say(person("bo@example.com")), false)).toBeUndefined();

    const two = deps(entry(["bo@example.com", OWNER], "bo@example.com"));
    const owners = await speakerNoteIfDue(two, say(person(OWNER)), false);
    expect(owners?.text).toContain("You are the assistant of bo@example.com, who was given limited access");
    expect(owners?.text).toContain("what you say here, they read too");
    // Named once: whose assistant it is already says they are here.
    expect(owners?.text).not.toContain("Also writing here");
    const theirs = await speakerNoteIfDue(two, say(person("bo@example.com")), false);
    expect(theirs?.text).toContain("Also writing here: ada@example.com, who owns this sandbox.");
});

test("somebody whose access ended is said to have none", async () => {
    const note = await speakerNoteIfDue(deps(entry(["gone@example.com", OWNER])), say(person("gone@example.com")), false);
    expect(note?.text).toContain("gone@example.com, whose access to this sandbox has ended");
});

test("words said into a running turn are named only where somebody else writes there", async () => {
    expect(await steeredBy(deps(entry([OWNER])), "c1", person(OWNER))).toBeUndefined();
    expect(await steeredBy(deps(entry([OWNER, "bo@example.com"])), "c1", person("bo@example.com", "Bo"))).toBe(
        "From Bo (bo@example.com), who was given limited access to this sandbox by whoever manages it:",
    );
    expect(await steeredBy(deps(entry([OWNER, "bo@example.com"])), "c1", { kind: "agent", conversationId: "c2" })).toBeUndefined();
});
