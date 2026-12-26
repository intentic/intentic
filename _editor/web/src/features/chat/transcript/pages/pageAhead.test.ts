import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { defineComponent, h, useTemplateRef } from "vue";
import { mounting } from "../../../../testing/mounting";
import { pageQueue, type PageRoom, type PageTurn, usePageAhead } from "./pageAhead";

// When a page in a chat is drawn: the nearest few stand ready before the reader reaches them, one at a time while the
// window is idle, and one they reach first is drawn at once.

// Past every promise already on its way.
const flushed = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

describe(`the line of pages`, () => {
    // Runs what the queue left for idle moments until it has nothing left to do.
    const lineOf = (room: PageRoom) => {
        const idle: (() => void)[] = [];
        const log: string[] = [];
        const queue = pageQueue(
            () => room,
            (task) => idle.push(task),
        );
        const settled = async (): Promise<void> => {
            for (let quiet = 0; quiet < 3; quiet += 1) {
                while (idle.length > 0) {
                    idle.shift()!();
                    quiet = 0;
                }
                await flushed();
            }
        };
        const page = (name: string, distance: number | undefined, read: () => Promise<unknown> = () => Promise.resolve()): PageTurn => {
            const turn: PageTurn = {
                distance: () => distance,
                read: () => {
                    log.push(`read ${name}`);
                    return read();
                },
                draw: () => log.push(`draw ${name}`),
            };
            queue.wait(turn);
            return turn;
        };
        return { queue, log, settled, page, idle };
    };

    it(`does nothing until the window is idle, then starts with the page nearest the reader`, async () => {
        const { log, settled, page, idle } = lineOf({ drawn: 4, read: 8 });
        page(`far`, 9_000);
        page(`near`, 1_500);
        expect([log, idle.length]).toEqual([[], 1]);
        await settled();
        // The far one's file is read meanwhile, but it is not drawn while the near one still is being.
        expect(log).toEqual([`read near`, `read far`, `draw near`]);
    });

    it(`draws one at a time, and stops once enough stand ready, until the reader comes to one`, async () => {
        const { queue, log, settled, page } = lineOf({ drawn: 2, read: 3 });
        const [a, b, c] = [page(`a`, 1), page(`b`, 2), page(`c`, 3), page(`d`, 4)];
        for (const turn of [a!, b!, c!]) {
            await settled();
            queue.settle(turn);
        }
        await settled();
        expect(log).toEqual([`read a`, `read b`, `draw a`, `read c`, `draw b`]);
        queue.leave(a!);
        await settled();
        expect(log.slice(5)).toEqual([`read d`, `draw c`]);
    });

    it(`gives the turn on when the reader comes to the page being drawn, or it is gone`, async () => {
        const { queue, log, settled, page } = lineOf({ drawn: 4, read: 8 });
        const a = page(`a`, 1);
        page(`b`, 2);
        await settled();
        queue.leave(a);
        await settled();
        expect(log).toContain(`draw b`);
    });

    it(`leaves a page it could not read, or that stands in a hidden pane, for when the reader comes to it`, async () => {
        const { log, settled, page } = lineOf({ drawn: 4, read: 8 });
        page(`offline`, 1, () => Promise.reject(new Error(`the sandbox is away`)));
        page(`hidden`, undefined);
        page(`c`, 3);
        await settled();
        expect(log).toEqual([`read offline`, `read c`, `draw c`]);
    });
});

describe(`a page in a chat`, () => {
    const mount = mounting();
    let watched: { readonly root: Element | null; readonly report: (entries: { isIntersecting: boolean }[]) => void }[];
    beforeEach(() => {
        watched = [];
        stubGlobal(
            `IntersectionObserver`,
            class {
                constructor(report: (entries: { isIntersecting: boolean }[]) => void, { root }: { root: Element | null }) {
                    watched.push({ root, report });
                }
                observe(): void {}
                disconnect(): void {}
            },
        );
    });
    afterEach(unstubAllGlobals);

    // Watched against the window, a page inside the chat's scroller counted as near only once it was on the screen: the
    // window's margin does not reach through a scroller in between (2026-12-26).
    it(`is watched for within the chat's own scroller, and drawn when the reader nears it`, async () => {
        let ahead!: ReturnType<typeof usePageAhead>;
        const Framed = defineComponent({
            setup() {
                ahead = usePageAhead(useTemplateRef<HTMLElement>(`box`), { ahead: () => false, read: () => Promise.resolve() });
                return () => h(`div`, { class: `chat-scroller` }, h(`div`, { ref: `box` }));
            },
        });
        mount(Framed);
        await flushed();
        expect(watched.map(({ root }) => root?.className)).toEqual([`chat-scroller`]);
        watched[0]!.report([{ isIntersecting: false }]);
        expect(ahead.due.value).toBe(false);
        watched[0]!.report([{ isIntersecting: true }]);
        expect(ahead.due.value).toBe(true);
    });
});
