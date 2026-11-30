import { unstubbed } from "@intentic/testing";
import { FrameLog } from "./frames.js";
import { MARK_COLOURS, markedShot, MAX_MARKS } from "./marks.js";
import { decodePng, encodePng, type Pixels } from "./png.js";
import { type Desktop, DesktopError, type ElementTree, type Rect, type UiElement } from "./types.js";
import { ElementRefs } from "./view.js";

/* A set-of-marks screenshot: which controls of which window get a number, where the boxes land once the frame was cut
   and shrunk, what the legend says, and that its refs are the ones the next pointer or ui_act call takes. */

const GREY = 90;
const WORDS = { pointerTool: "input" } as const;

const element = (overrides: Partial<UiElement>): UiElement => ({
    id: "e",
    role: "push button",
    name: "OK",
    value: undefined,
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    enabled: true,
    focused: false,
    actions: ["invoke"],
    depth: 1,
    ...overrides,
});

const CONTROLS: readonly UiElement[] = [
    element({ id: "pane", role: "filler", name: "", actions: [], bounds: { x: 0, y: 0, width: 1280, height: 800 } }),
    element({ id: "save", name: "Save", bounds: { x: 100, y: 100, width: 80, height: 30 } }),
    element({ id: "name", role: "text", name: "Name", value: "Ada", actions: ["set_value", "focus"], bounds: { x: 100, y: 200, width: 200, height: 24 } }),
    element({ id: "off", name: "Delete", enabled: false, bounds: { x: 300, y: 100, width: 80, height: 30 } }),
    element({ id: "hidden", name: "Scrolled away", bounds: { x: 0, y: 0, width: 0, height: 0 } }),
    // The label inside the Save button, at the very same place: one mark is enough.
    element({ id: "save-label", role: "label", name: "Save", actions: ["invoke"], bounds: { x: 100, y: 100, width: 80, height: 30 } }),
];

interface Fake {
    readonly desktop: Desktop;
    readonly asked: (string | undefined)[];
}

const fake = (size: { width: number; height: number }, tree: () => ElementTree): Fake => {
    const asked: (string | undefined)[] = [];
    const desktop = unstubbed<Desktop>("desktop", {
        frame: async () => ({ ...size, origin: { x: 0, y: 0 } }),
        capture: async (region?: Rect) =>
            encodePng({ width: region?.width ?? size.width, height: region?.height ?? size.height, data: new Uint8Array((region?.width ?? size.width) * (region?.height ?? size.height) * 3).fill(GREY) }),
        elements: async (window?: string) => {
            asked.push(window);
            return tree();
        },
    });
    return { desktop, asked };
};

const treeOf = (elements: readonly UiElement[]): ElementTree => ({ window: { id: "4711:0x400001", title: "Signup", app: "zenity" }, elements, truncated: false });

const pixelAt = (image: Pixels, x: number, y: number): number[] => Array.from(image.data.subarray((y * image.width + x) * 3, (y * image.width + x) * 3 + 3));

const FIRST = [...(MARK_COLOURS[0] ?? [])];
const SECOND = [...(MARK_COLOURS[1] ?? [])];

test("the focused window's operable controls are numbered on the image, and the legend ties each number to a ref", async () => {
    const screen = fake({ width: 1280, height: 800 }, () => treeOf(CONTROLS));
    const refs = new ElementRefs();
    const { shot, legend } = await markedShot(screen.desktop, new FrameLog(), refs, { kind: "desktop" }, undefined, WORDS);
    expect(screen.asked).toEqual([undefined]);
    const lines = legend.split("\n");
    expect(lines[0]).toMatch(/^Marked 2 controls of the window \[4711:0x400001\] "Signup" \(zenity\)\. .*`element` to the input tool/);
    expect(lines.slice(1)).toEqual([
        expect.stringMatching(/^\[1\] push button "Save" ref=[a-z]{2}1$/),
        expect.stringMatching(/^\[2\] text "Name" = "Ada" ref=[a-z]{2}2$/),
    ]);
    const ref = (index: number): string => /ref=(\S+)$/.exec(lines[index] ?? "")?.[1] ?? "";
    expect(refs.resolve(ref(1))).toEqual({ window: "4711:0x400001", id: "save", role: "push button", name: "Save" });
    expect(refs.resolve(ref(2)).id).toBe("name");
    const image = decodePng(shot.png);
    expect([image.width, image.height]).toEqual([1280, 800]);
    expect(pixelAt(image, 100, 100)).toEqual(FIRST);
    expect(pixelAt(image, 179, 129)).toEqual(FIRST);
    expect(pixelAt(image, 140, 115)).toEqual([GREY, GREY, GREY]);
    expect(pixelAt(image, 100, 200)).toEqual(SECOND);
    // The disabled button gets no box.
    expect(pixelAt(image, 300, 115)).toEqual([GREY, GREY, GREY]);
});

test("boxes land in the image's pixels after the frame was shrunk, and after a region was cut out", async () => {
    // 2560×1600 is shown at half its size or less: the Save button's corner moves with it.
    const big = fake({ width: 2560, height: 1600 }, () => treeOf([element({ id: "save", name: "Save", bounds: { x: 1000, y: 600, width: 200, height: 80 } })]));
    const shrunk = await markedShot(big.desktop, new FrameLog(), new ElementRefs(), { kind: "desktop" }, undefined, WORDS);
    const scale = shrunk.shot.frame.width / 2560;
    expect(scale).toBeLessThan(0.6);
    const image = decodePng(shrunk.shot.png);
    expect(pixelAt(image, Math.round(1000 * scale), Math.round(600 * scale))).toEqual(FIRST);
    expect(pixelAt(image, Math.round(1100 * scale), Math.round(640 * scale))).toEqual([GREY, GREY, GREY]);

    const window = fake({ width: 1280, height: 800 }, () => treeOf(CONTROLS));
    const region = { x: 80, y: 80, width: 400, height: 300 };
    const cut = await markedShot(window.desktop, new FrameLog(), new ElementRefs(), { kind: "window", id: "0x400001" }, region, WORDS);
    expect(window.asked).toEqual(["0x400001"]);
    const inRegion = decodePng(cut.shot.png);
    expect([inRegion.width, inRegion.height]).toEqual([400, 300]);
    expect(pixelAt(inRegion, 20, 20)).toEqual(FIRST);
    expect(pixelAt(inRegion, 20, 120)).toEqual(SECOND);
});

test("a control outside the screenshot gets no mark, and a window with none visible says so and keeps the old refs", async () => {
    const refs = new ElementRefs();
    const [kept] = refs.mint("1", [element({ id: "kept" })]);
    const outside = fake({ width: 1280, height: 800 }, () => treeOf([element({ id: "far", name: "Far", bounds: { x: 1000, y: 700, width: 50, height: 20 } })]));
    const { shot, legend } = await markedShot(outside.desktop, new FrameLog(), refs, { kind: "region", rect: { x: 0, y: 0, width: 100, height: 100 } }, { x: 0, y: 0, width: 300, height: 300 }, WORDS);
    expect(legend).toMatch(/^No marks on it: the window \[4711:0x400001\] "Signup" \(zenity\) shows no control this screenshot can see\. Use coordinates/);
    expect(decodePng(shot.png).data.every((value) => value === GREY)).toBe(true);
    expect(refs.resolve(kept ?? "").id).toBe("kept");
});

test("where controls cannot be read, the screenshot still comes, unmarked, with the reason and what to do instead", async () => {
    const screen = fake({ width: 1280, height: 800 }, () => {
        throw new DesktopError("Reading a window's controls here needs cua-driver, which is not installed. Use a screenshot and its coordinates.");
    });
    const log = new FrameLog();
    const { shot, legend } = await markedShot(screen.desktop, log, new ElementRefs(), { kind: "desktop" }, undefined, WORDS);
    expect(legend).toBe("No marks on it: Reading a window's controls here needs cua-driver, which is not installed. Use a screenshot and its coordinates.");
    expect(log.latest()).toBe(shot.frame);
    expect(decodePng(shot.png).data.every((value) => value === GREY)).toBe(true);
    // Anything else is not a missing reader, and is not swallowed.
    const broken = fake({ width: 1280, height: 800 }, () => {
        throw new Error("boom");
    });
    await expect(markedShot(broken.desktop, new FrameLog(), new ElementRefs(), { kind: "desktop" }, undefined, WORDS)).rejects.toThrow("boom");
});

test("past the cap only the first controls are marked, and the legend says how to reach the rest", async () => {
    const many = Array.from({ length: MAX_MARKS + 20 }, (_, index) =>
        element({ id: `b${index}`, name: `Button ${index}`, bounds: { x: 20 + (index % 12) * 100, y: 20 + Math.floor(index / 12) * 60, width: 60, height: 24 } }),
    );
    const screen = fake({ width: 1280, height: 800 }, () => treeOf(many));
    const { legend } = await markedShot(screen.desktop, new FrameLog(), new ElementRefs(), { kind: "desktop" }, undefined, WORDS);
    expect(legend).toContain(`the first ${MAX_MARKS} of ${MAX_MARKS + 20} (ui_elements with a query finds the rest)`);
    expect(legend.split("\n")).toHaveLength(MAX_MARKS + 1);
    expect(legend).toMatch(new RegExp(`\\n\\[${MAX_MARKS}\\] push button "Button ${MAX_MARKS - 1}" ref=[a-z]{2}${MAX_MARKS}$`));
});

test("a window id that is no window list's spelling is refused before any reader is asked", async () => {
    const screen = fake({ width: 1280, height: 800 }, () => treeOf(CONTROLS));
    await expect(markedShot(screen.desktop, new FrameLog(), new ElementRefs(), { kind: "window", id: "1; rm -rf /" }, undefined, WORDS)).rejects.toThrow(/is not a window id/);
    expect(screen.asked).toEqual([]);
});
