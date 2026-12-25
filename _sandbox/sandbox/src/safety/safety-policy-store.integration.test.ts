import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { fileSafetyPolicyStore } from "./safety-policy-store.js";

const store = async (granted: () => Promise<readonly string[]> = async () => []) => {
    const dir = await mkdtemp(join(tmpdir(), "safety-"));
    const path = join(dir, "safety.md");
    return { path, policy: fileSafetyPolicyStore(path, granted) };
};

// Absent is not unconfigured: the shipped text describes the posture a workspace already has, so the judge reads a real
// policy on the first turn rather than an empty string meaning "ask about nothing".
test("with no file, it reads as the shipped default and says it is not the owner's own", async () => {
    const { policy } = await store();
    expect(await policy.get()).toEqual({ text: DEFAULT_SAFETY_POLICY, custom: false });
    expect(await policy.text()).toBe(DEFAULT_SAFETY_POLICY);
});

// An empty file is a policy, not a missing one: it means "ask about nothing beyond the hard rule". Falling back to the
// default here would silently reinstate rules the owner deleted on purpose.
test("an emptied file is the owner's own policy, not a fallback to the default", async () => {
    const { path, policy } = await store();
    await writeFile(path, ``, "utf8");
    expect(await policy.get()).toEqual({ text: ``, custom: true });
});

// Only absence means the shipped default: an owner's policy that is there but cannot be read would otherwise be judged
// by the default's rules.
test("a policy that exists but cannot be read is an error, never the shipped default", async () => {
    const { path, policy } = await store();
    await mkdir(path);
    await expect(policy.get()).rejects.toThrow("EISDIR");
    await expect(policy.text()).rejects.toThrow("EISDIR");
    expect((await stat(path)).isDirectory()).toBe(true);
});

// The card's Always button no longer touches this file: the lines it allowed are owner-wide grants (roles/owner-grants.ts)
// the judge reads after the owner's own text. The Safety page still shows, and saves, only what the owner wrote.
test("the judge reads the owner's text followed by the allowed lines, and the page's reading has none of them", async () => {
    const { path, policy } = await store(async () => [`Deleting build directories under /work is fine.`, `Pushing to a scratch branch is fine.`]);
    await policy.set(`Ask me before anything.`);

    const judged = await policy.text();
    expect(judged).toBe(
        [
            `Ask me before anything.`,
            ``,
            `## Allowed with Always on permission cards`,
            ``,
            `Lines the owner allowed with Always on a card, oldest first. They hold in every conversation until the owner takes one back under Access.`,
            ``,
            `- Deleting build directories under /work is fine.`,
            `- Pushing to a scratch branch is fine.`,
            ``,
        ].join(`\n`),
    );
    expect(await policy.get()).toEqual({ text: `Ask me before anything.\n`, custom: true });
    expect(await readFile(path, `utf8`)).toBe(`Ask me before anything.\n`);
});

// Every write ends in exactly one newline, and a file written by hand without one still ends its last line first.
test("a save ends in one newline, and the allowed lines never run onto an unterminated last line", async () => {
    const { path, policy } = await store(async () => [`A.`]);
    for (const saved of [`One line.`, `One line.\n`]) {
        await policy.set(saved);
        expect(await readFile(path, "utf8")).toBe(`One line.\n`);
    }
    await writeFile(path, `One line.`, "utf8");
    expect((await policy.text()).startsWith(`One line.\n\n## Allowed`)).toBe(true);
});

// A grants file this build cannot read is the grants store's to say (roles/owner-grants.ts: it reads as none and warns);
// a reading that fails outright is never turned into a policy with some lines missing.
test("a failed reading of the allowed lines is an error, never a quiet policy without them", async () => {
    const { policy } = await store(async () => {
        throw new Error("disk is gone");
    });
    await expect(policy.text()).rejects.toThrow("disk is gone");
});
