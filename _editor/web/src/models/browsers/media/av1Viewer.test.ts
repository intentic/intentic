import { type Av1World, av1Viewer } from "./av1Viewer";

const world = (over: Partial<Av1World> = {}): Av1World => ({
    touch: () => false,
    cores: () => 8,
    supported: async () => true,
    smooth: async () => true,
    ...over,
});

describe("av1Viewer", () => {
    it("takes AV1 on a computer whose browser decodes it fast enough", async () => {
        const asked: unknown[] = [];
        const viewer = av1Viewer(
            world({
                supported: async (config) => {
                    asked.push(config.codec);
                    return true;
                },
                smooth: async (video) => {
                    asked.push(video.contentType);
                    return true;
                },
            }),
        );
        expect(await viewer.takes()).toBe(true);
        expect(await viewer.takes()).toBe(true);
        // Asked once, however many windows open.
        expect(asked).toEqual([`av01.1.08M.08`, `video/mp4; codecs="av01.1.08M.08"`]);
    });

    it("takes H.264 on a phone, on few cores, and where the browser cannot or cannot keep up", async () => {
        const answers = await Promise.all(
            [
                world({ touch: () => true }),
                world({ cores: () => 2 }),
                world({ supported: async () => false }),
                world({ smooth: async () => false }),
                world({
                    supported: async () => {
                        throw new Error(`no`);
                    },
                }),
            ].map((one) => av1Viewer(one).takes()),
        );
        expect(answers).toEqual([false, false, false, false, false]);
    });

    it("stops taking it once its decoder refused the stream", async () => {
        const viewer = av1Viewer(world());
        expect(await viewer.takes()).toBe(true);
        viewer.refuse();
        expect(await viewer.takes()).toBe(false);
    });
});
