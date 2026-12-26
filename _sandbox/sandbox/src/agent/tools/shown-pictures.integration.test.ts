import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { ARTIFACTS_DIR, SHOWN_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { withShownPicturesKept } from "./shown-pictures.js";

let root: string;
const warned: unknown[] = [];
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "shown-pictures-"));
    warned.length = 0;
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const put = async (path: string, bytes: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), bytes);
};
const showing = (id: string, path: string): AgentEvent => ({
    kind: "tool_call_update",
    id,
    status: "completed",
    content: [
        { type: "text", text: "### Result" },
        { type: "image", path },
    ],
});
const pictureOf = (event: AgentEvent): string | undefined =>
    event.kind === "tool_call_update" ? event.content?.flatMap((entry) => (entry.type === "image" ? [entry.path] : []))[0] : undefined;

// The pictures a turn's cards name once relayed; `act` is what the agent does after seeing each.
const relayed = async (events: readonly AgentEvent[], act: (index: number) => Promise<void> = async () => {}): Promise<(string | undefined)[]> => {
    const frames = async function* (): AsyncGenerator<AgentEvent> {
        for (const [index, event] of events.entries()) {
            yield event;
            await act(index);
        }
    };
    const paths: (string | undefined)[] = [];
    const deps = { workspace: { root }, logger: { warn: (...said: unknown[]) => void warned.push(said) } };
    for await (const event of withShownPicturesKept(deps, "c1", frames())) {
        paths.push(pictureOf(event));
    }
    return paths;
};

// rabbit-4zw7 (2026-12-26): the turn's last command was `rm -f …/artifacts/browser/rl-*.png`.
test("a picture the agent deletes once it has seen it, or takes again under its name, stands on its card as it was shown", async () => {
    const shot = `${ARTIFACTS_DIR}browser/after.png`;
    await put(shot, "first take");
    const paths = await relayed([showing("s1", shot), showing("r1", shot), showing("s2", shot)], async (index) => {
        await (index === 1 ? put(shot, "second take") : index === 2 ? rm(join(root, shot)) : Promise.resolve());
    });
    const [taken, readBack, retaken] = paths.map((path) => path ?? "");
    expect(taken).toMatch(new RegExp(`^${SHOWN_DIR}c1/[0-9a-f]{16}/after\\.png$`));
    expect(readBack).toBe(taken!);
    expect(await Promise.all([taken!, retaken!].map((path) => readFile(join(root, path), "utf8")))).toEqual(["first take", "second take"]);
});

test("an upload, a checkout's own picture and a file that is not there keep the path their card named", async () => {
    const [upload, inRepo, lost] = [`${ARTIFACTS_DIR}attachments/u1/mockup.png`, "app/logo.png", `${ARTIFACTS_DIR}browser/lost.png`];
    await put(upload, "theirs");
    await put(inRepo, "the code's");
    expect(await relayed([upload, inRepo, lost].map((path, index) => showing(`s${index}`, path)))).toEqual([upload, inRepo, lost]);
    expect(warned).toEqual([]);
});
