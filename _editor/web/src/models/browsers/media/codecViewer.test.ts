import { type CodecWorld, codecViewer } from "./codecViewer";

const world = (over: Partial<CodecWorld> = {}): CodecWorld => ({
    touch: () => false,
    cores: () => 8,
    supported: async () => true,
    smooth: async () => true,
    ...over,
});

const plays =
    (...families: readonly string[]) =>
    async ({ codec }: VideoDecoderConfig) =>
        families.some((family) => codec.startsWith(family));

const said = (...worlds: readonly CodecWorld[]) => Promise.all(worlds.map((one) => codecViewer(one).query()));

describe("codecViewer", () => {
    it("asks for AV1 on a computer that keeps up with it", async () => {
        expect(await said(world())).toEqual([`&av1=1`]);
    });

    it("prefers H.264 on a phone, on few cores, and where the browser does not expect to keep up", async () => {
        const slow = [world({ touch: () => true }), world({ cores: () => 2 }), world({ smooth: async () => false })];
        expect(await said(...slow)).toEqual([`&av1=slow`, `&av1=slow`, `&av1=slow`]);
    });

    it("says that it plays no H.264, on a phone too", async () => {
        const supported = plays(`av01`);
        expect(await said(world({ supported }), world({ supported, touch: () => true }))).toEqual([`&av1=1&h264=0`, `&av1=1&h264=0`]);
    });

    it("says nothing where AV1 does not play, or nothing can be asked", async () => {
        const broken = async () => {
            throw new Error(`no`);
        };
        const none = [plays(`avc1`), plays(), async () => undefined, broken].map((supported) => world({ supported }));
        expect(await said(...none)).toEqual([``, ``, ``, ``]);
    });

    it("dials for H.264 once its decoder refused the stream, where it plays that", async () => {
        const viewer = codecViewer(world());
        expect(await viewer.query()).toBe(`&av1=1`);
        expect(viewer.refuse()).toBe(true);
        expect(await viewer.query()).toBe(``);
        expect(viewer.refuse()).toBe(false);
        const alone = codecViewer(world({ supported: plays(`av01`) }));
        await alone.query();
        expect(alone.refuse()).toBe(false);
        expect(await alone.query()).toBe(`&av1=1&h264=0`);
    });
});
