import { AppSocket } from "./appSocket";

// The app's end: what it was told, a batch at a time, and a way to speak.
const app = () => {
    let hear: (message: unknown) => void = () => {};
    let attached: (viewer: number) => void = () => {};
    let refused: (error: Error) => void = () => {};
    const said: unknown[][] = [];
    const taken: (() => void)[] = [];
    const socket = new AppSocket({
        attach: (heard) => {
            hear = heard;
            return new Promise((resolve, reject) => ([attached, refused] = [resolve, reject]));
        },
        say: (_viewer, batch) => {
            said.push([...batch]);
            return new Promise<void>((resolve) => taken.push(resolve));
        },
    });
    const heard: unknown[] = [];
    socket.addEventListener(`open`, () => heard.push(`open`));
    socket.addEventListener(`message`, (event) => {
        const { data } = event as MessageEvent<unknown>;
        heard.push(data instanceof ArrayBuffer ? data.byteLength : JSON.parse(String(data)));
    });
    socket.addEventListener(`close`, (event) => heard.push([`close`, (event as CloseEvent).code, (event as CloseEvent).reason]));
    return {
        socket,
        said,
        taken,
        heard,
        hear: (message: unknown) => hear(message),
        attached: (viewer: number) => attached(viewer),
        refused: (error: Error) => refused(error),
    };
};
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

it(`keeps what comes before it is open, and hands it over in order`, async () => {
    const { hear, attached, heard } = app();
    hear({ type: `grid`, cols: 80, rows: 24 });
    hear(new Uint8Array(3).buffer);
    expect(heard).toEqual([]);
    attached(1);
    await settled();
    expect(heard).toEqual([`open`, { type: `grid`, cols: 80, rows: 24 }, 3]);
});

it(`sends what is typed in order, the next batch only once the one before was taken`, async () => {
    const { socket, attached, said, taken } = app();
    attached(1);
    await settled();
    for (const data of [`l`, `s`, `\r`]) {
        socket.send(JSON.stringify({ type: `input`, data }));
    }
    expect(said).toEqual([[{ type: `input`, data: `l` }]]);
    taken[0]?.();
    await settled();
    expect(said[1]).toEqual([
        { type: `input`, data: `s` },
        { type: `input`, data: `\r` },
    ]);
});

it(`says how much has arrived as it does, so the app can hold a flood back`, async () => {
    const { hear, attached, said } = app();
    attached(1);
    await settled();
    hear(new Uint8Array(100_000).buffer);
    expect(said).toEqual([]);
    hear(new Uint8Array(100_000).buffer);
    expect(said).toEqual([[{ type: `drawn`, bytes: 200_000 }]]);
});

it(`closes once: with the shell's end, with the app letting go, or with why it was refused`, async () => {
    const ended = app();
    ended.attached(1);
    await settled();
    ended.hear({ type: `exit`, code: 0 });
    ended.socket.close();
    expect(ended.heard).toEqual([`open`, { type: `exit`, code: 0 }, [`close`, 1000, ``]]);

    const dropped = app();
    dropped.attached(1);
    await settled();
    dropped.hear({ type: `closed` });
    expect(dropped.heard).toEqual([`open`, [`close`, 1001, ``]]);

    const refused = app();
    refused.refused(new Error(`64 terminals are open`));
    await settled();
    expect(refused.heard).toEqual([[`close`, 1011, `64 terminals are open`]]);
});

it(`tells the app it left, even when it left before it was let in`, async () => {
    const { socket, attached, said } = app();
    socket.close();
    attached(7);
    await settled();
    expect(said).toEqual([[{ type: `leave` }]]);
});
