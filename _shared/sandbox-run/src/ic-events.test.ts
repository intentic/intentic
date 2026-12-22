import { eventOf, icLine, sentenceOf } from "./ic-events.js";

const MIB = 1024 * 1024;
const said = (text: string) => eventOf({ text });

describe(`a line ic printed`, () => {
    it(`is an event and the words it stands for, from an ic asked for them`, () => {
        const line = icLine(`{"event":"bytes","done":5,"total":10,"said":"downloading","text":"      downloading"}`);
        expect(line).toEqual({ text: `      downloading`, event: { event: `bytes`, done: 5, total: 10, said: `downloading` } });
        expect(eventOf(line)).toEqual(line.event);
    });

    it(`is itself when it is no event`, () => {
        for (const text of [`intentic: hello`, `{"event":"broken`, `{"event":"step"}`, `{"state":"ready"}`, ``]) {
            expect(icLine(text)).toEqual({ text });
        }
    });
});

describe(`an older ic's words`, () => {
    it(`name a step by its marker, and nothing else`, () => {
        expect(said(`intentic: [checking-docker] Docker is ready.  `)).toEqual({ event: `step`, phase: `checking-docker`, said: `Docker is ready.` });
        expect(said(`intentic: [preflight] `)).toEqual({ event: `step`, phase: `preflight`, said: `` });
        for (const other of [
            `intentic: [preflight]`,
            `intentic: [Preflight] x`,
            `intentic: [pulling_image] x`,
            `intentic: [] x`,
        ]) {
            expect(said(other)?.event).toBe(`note`);
        }
        expect(said(`intentic-requirement: {"id":"virtualization"}`)).toBeUndefined();
    });

    it(`are the sentence to show for a step, but for output and the lines that go on with one`, () => {
        expect(sentenceOf(said(`intentic: [preflight] checking this device…`))).toBe(`checking this device…`);
        expect(sentenceOf(said(`intentic: starting runner omen…`))).toBe(`starting runner omen…`);
        expect(sentenceOf({ event: `note`, said: `two things\n  the second`, caution: true })).toBe(`two things`);
        for (const other of [`intentic:   checking the daemon…`, `intentic: `, `aaaaaaaaaaaa: Pull complete`, `#6 2.181 info: profile`]) {
            expect(sentenceOf(said(other))).toBeUndefined();
        }
    });

    it(`say how far a layer of the pull is, its id in either case`, () => {
        const layers: readonly (readonly [string, string, number])[] = [
            [`6e3729cf69e0: Pull complete`, `6e3729cf69e0`, 1],
            [`a1f1879bd7bf: Downloading [====>    ]  12.3MB/45.6MB`, `a1f1879bd7bf`, 0.15],
            [`c4e6c4d4ab21: Already exists`, `c4e6c4d4ab21`, 1],
            [`9f0a1b2c3d4e: Waiting`, `9f0a1b2c3d4e`, 0],
            [`abcdef123456: Extracting [=====>   ]  1.2MB/3.4MB`, `abcdef123456`, 0.8],
            [`abcdef: Verifying Checksum`, `abcdef`, 0.6],
            [`6E3729CF69E0: Pull complete`, `6E3729CF69E0`, 1],
        ];
        for (const [line, id, share] of layers) {
            expect(said(line)).toEqual({ event: `layer`, id, share, said: line });
        }
        for (const other of [`stable: Pulling from intentic/sandbox`, `Digest: sha256:6a1f0e4b`, `note: Waiting`, `abc: Waiting`, `6e3729cf69e0: something else`]) {
            expect(said(other)).toBeUndefined();
        }
    });

    it(`count the image's bytes, a megabyte being 1024 × 1024 of them`, () => {
        expect(said(`      downloading the sandbox image: 812 of 2140 MB (11.2 MB/s)`)).toEqual({
            event: `bytes`,
            done: 812 * MIB,
            total: 2140 * MIB,
            said: `downloading the sandbox image: 812 of 2140 MB (11.2 MB/s)`,
        });
    });
});
