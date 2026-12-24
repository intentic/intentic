import { keepWatchers } from "./signInWatchers";

// What a sign-in's poll does with the attempt's word on who still watches its landing (signInWatchers.ts).

const ROG = { kind: `device`, label: `rog` } as const;
const BRAVE = { kind: `browser`, label: `Brave on Windows` } as const;
type Watcher = typeof ROG | typeof BRAVE;
interface Flow {
    readonly handshake: string;
    readonly catchers: readonly Watcher[];
}
interface FlowRef {
    value: Flow | undefined;
}
const flowOf = (catchers: readonly Watcher[]): FlowRef => ({ value: { handshake: `h1`, catchers } });

test(`a watcher the attempt no longer names leaves the panel's list, so it stops promising a finish by itself`, () => {
    const flow = flowOf([ROG, BRAVE]);
    keepWatchers([BRAVE], flow, (live) => live.handshake === `h1`);
    expect(flow.value?.catchers).toEqual([BRAVE]);
    keepWatchers([], flow, (live) => live.handshake === `h1`);
    expect(flow.value?.catchers).toEqual([]);
});

