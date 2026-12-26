import { type Av1World, av1Viewer } from "./av1Viewer";

const world = (over: Partial<Av1World> = {}): Av1World => ({
    touch: () => false,
    cores: () => 8,
    supported: async () => true,
    smooth: async () => true,
    ...over,
});

describe("av1Viewer", () => {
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
