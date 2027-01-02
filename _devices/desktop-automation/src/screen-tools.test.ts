import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { FrameLog } from "./frames.js";
import { type ScreenGate, screenTools } from "./screen-tools.js";
import type { ChangeWatch, Desktop, Pixels, Point } from "./types.js";
import { ElementRefs } from "./view.js";

/* Several steps in one call of the tool that points and types: judged before any is done, done in order, and looked at once. */

const AnswerSchema = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })), isError: z.boolean() });

const SIZE = { width: 320, height: 200 };

const seated = (gate: Partial<ScreenGate<undefined>> = {}, fails?: string) => {
    const done: string[] = [];
    let looks = 0;
    let shade = 0;
    const act = async (what: string): Promise<void> => {
        if (what === fails) {
            throw new Error("the desktop refused it");
        }
        done.push(what);
        shade += 1;
    };
    const at = ({ x, y }: Point): string => `${x},${y}`;
    // SAFETY: these tests reach no other Desktop method.
    const screen = {
        frame: async () => ({ ...SIZE, origin: { x: 0, y: 0 } }),
        capturePixels: async (): Promise<Pixels> => {
            looks += 1;
            return { ...SIZE, data: new Uint8Array(SIZE.width * SIZE.height * 3).fill(shade) };
        },
        watchChanges: async (): Promise<ChangeWatch> => ({ wait: async () => await sleep(1).then(() => "settled" as const), close: () => done.push("·") }),
        displays: async () => [],
        click: async (to: Point) => await act(`click ${at(to)}`),
        type: async (text: string) => await act(`type ${text}`),
        key: async (combo: string) => await act(`key ${combo}`),
    } as unknown as Desktop;
    const tool = screenTools<undefined>(
        {
            open: async () => ({ screen }),
            frames: new FrameLog(),
            refs: new ElementRefs(),
            pointerTool: "input",
            place: "here",
            displays: false,
            readsClipboard: false,
        },
        { drive: () => undefined, ...gate },
    ).pointer;
    return {
        done,
        looks: () => looks,
        changes: () => void (shade += 1),
        call: async (args: z.input<typeof tool.input>) => {
            const { content, isError } = AnswerSchema.parse(await tool.run(tool.input.parse(args), undefined));
            return {
                said: content.flatMap(({ text }) => text ?? []).join("\n"),
                pictures: content.filter(({ type }) => type === "image").length,
                isError,
            };
        },
    };
};

const filled: Parameters<ReturnType<typeof seated>["call"]>[0] = {
    action: "left_click",
    coordinate: [10, 20],
    next: [
        { action: "type", text: "ann" },
        { action: "key", text: "Tab" },
        { action: "type", text: "lee" },
        { action: "key", text: "Return" },
    ],
};

test("the steps are done in order, each once the screen has reacted to the one before, with one picture at the end", async () => {
    const { call, done, looks } = seated();
    const answer = await call(filled);
    expect(done).toEqual(["click 10,20", "·", "type ann", "·", "key Tab", "·", "type lee", "·", "key Return", "·"]);
    expect(answer).toMatchObject({ isError: false, pictures: 1 });
    expect(answer.said).toStartWith("left click at (10, 20). Typed 3 characters. Pressed Tab. Typed 3 characters. Pressed Return.");
    expect(looks()).toBe(1);
});

test("a step that is not allowed refuses the whole call before anything is done", async () => {
    const pressed: string[] = [];
    const { call, done } = seated({
        typed: (text) => {
            if (text === "lee") {
                throw new Error("not that");
            }
        },
        pressed: (combo) => void pressed.push(combo),
    });
    await expect(call(filled)).rejects.toThrow("not that");
    expect(pressed).toEqual(["Tab"]);
    expect(done).toEqual([]);
});

test("the first step that fails ends the call, which names it, what was done, and shows the screen as it is", async () => {
    const { call, done } = seated({}, "key Tab");
    const answer = await call(filled);
    expect(done.filter((what) => what !== "·")).toEqual(["click 10,20", "type ann"]);
    expect(answer).toMatchObject({ isError: true, pictures: 1 });
    expect(answer.said).toStartWith(
        "Step 3 of 5 (key) failed: the desktop refused it Nothing after it was done. Before it: left click at (10, 20). Typed 3 characters.",
    );
    const first = seated({}, "click 10,20");
    await expect(first.call(filled)).rejects.toThrow("the desktop refused it");
});

test("the person at the screen is told of every step, and may hold each", async () => {
    let asked = 0;
    const { call, done } = seated({
        acting: async () => {
            asked += 1;
            if (asked === 2) {
                throw new Error("paused at the computer.");
            }
        },
    });
    expect((await call(filled)).said).toStartWith("Step 2 of 5 (type) failed: paused at the computer. Nothing after it was done.");
    expect(done.filter((what) => what !== "·")).toEqual(["click 10,20"]);
});

test("waits among the steps do not hide what the last one did, and a call takes no more than 16", async () => {
    const { call } = seated();
    const answer = await call({ action: "left_click", coordinate: [1, 2], next: [{ action: "wait", ms: 1 }] });
    expect(answer.said).toStartWith("left click at (1, 2). Waited 1ms.");
    expect(answer.pictures).toBe(1);
    await expect(call({ action: "wait", ms: 1, next: Array.from({ length: 16 }, () => ({ action: "wait" as const, ms: 1 })) })).rejects.toThrow();
});

test("a wait for a change counts from the last picture, and after another step from what that step came to", async () => {
    const { call, changes } = seated();
    await call({ action: "left_click", coordinate: [1, 2] });
    changes();
    expect((await call({ action: "wait", until: "change", ms: 5_000 })).said).toMatch(/^The screen changed \(0\.\d s\)\./);
    const waited = { action: "wait" as const, until: "change" as const, ms: 100 };
    expect((await call({ action: "left_click", coordinate: [1, 2], next: [waited] })).said).toStartWith("left click at (1, 2). Nothing changed within 0.1 s.");
    const answered = call({ action: "left_click", coordinate: [1, 2], next: [{ ...waited, ms: 5_000 }, { action: "key", text: "Return" }] });
    setTimeout(changes, 50);
    expect((await answered).said).toMatch(/^left click at \(1, 2\)\. The screen changed \(0\.\d s\)\. Pressed Return\./);
});
