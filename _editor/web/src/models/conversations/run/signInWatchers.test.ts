import { keepWatchers } from "./signInWatchers";

// What a sign-in's poll does with the attempt's word on who still watches its landing (signInWatchers.ts).

const ROG = { kind: `device`, label: `rog` } as const;
const BRAVE = { kind: `browser`, label: `Brave on Windows` } as const;
type Watcher = typeof ROG | typeof BRAVE;
interface Flow {
    readonly handshake: string;
    readonly catchers: readonly Watcher[];
    readonly landed: boolean;
}
interface FlowRef {
    value: Flow | undefined;
}
const flowOf = (catchers: readonly Watcher[]): FlowRef => ({ value: { handshake: `h1`, catchers, landed: false } });

test(`a watcher the attempt no longer names leaves the panel's list, so it stops promising a finish by itself`, () => {
    const flow = flowOf([ROG, BRAVE]);
    keepWatchers({ catchers: [BRAVE] }, flow, (live) => live.handshake === `h1`);
    expect(flow.value?.catchers).toEqual([BRAVE]);
    keepWatchers({ catchers: [] }, flow, (live) => live.handshake === `h1`);
    expect(flow.value?.catchers).toEqual([]);
});

test(`a landing somebody caught is marked on its own attempt alone, and taken back when the sandbox refused it`, () => {
    const flow = flowOf([ROG]);
    keepWatchers({ landed: true }, flow, (live) => live.handshake === `h2`);
    expect(flow.value).toEqual({ handshake: `h1`, catchers: [ROG], landed: false });
    keepWatchers({ landed: true }, flow, (live) => live.handshake === `h1`);
    expect(flow.value).toEqual({ handshake: `h1`, catchers: [ROG], landed: true });
    keepWatchers({ catchers: [] }, flow, (live) => live.handshake === `h1`);
    expect(flow.value).toEqual({ handshake: `h1`, catchers: [], landed: false });
});

