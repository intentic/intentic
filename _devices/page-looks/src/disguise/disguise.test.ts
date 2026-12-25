// What a site is told of the computer: the same to it each time, something else to the next, and never what is not there.
import "@intentic/testing/dom";
import { createHash } from "node:crypto";
import { disguise, type Given } from "./disguise.js";
import { commonCard, lesser } from "./machine.js";
import { Patches } from "./patches.js";
import { touch } from "./picture.js";
import { dice, digest, domainOf } from "./seed.js";
import { disguiseSound } from "./sound.js";

const seedOf = (site: string): Uint32Array => digest(`secret\n${site}`);

describe(`the numbers`, () => {
    it(`are SHA-256's, whatever the length`, () => {
        for (const text of [``, `abc`, `x`.repeat(55), `x`.repeat(56), `x`.repeat(64), `zażółć\nwp.pl`.repeat(9)]) {
            const real = createHash(`sha256`).update(text).digest();
            expect([...digest(text)]).toEqual(Array.from({ length: 8 }, (_, at) => real.readUInt32BE(at * 4)));
        }
    });

    it(`come in the same order for the same start`, () => {
        const [one, same, other] = [dice(1, 2, 3, 4), dice(1, 2, 3, 4), dice(1, 2, 3, 5)];
        const first = [one(), one(), one()];
        expect([same(), same(), same()]).toEqual(first);
        expect([other(), other(), other()]).not.toEqual(first);
    });

    it(`are one site's for all its names`, () => {
        expect([`login.bank.pl`, `bank.pl`, `a.shop.com.pl`, `x.y.co.uk`, `localhost`, `192.168.1.20`, `[::1]`].map(domainOf)).toEqual([
            `bank.pl`,
            `bank.pl`,
            `shop.com.pl`,
            `y.co.uk`,
            `localhost`,
            `192.168.1.20`,
            `[::1]`,
        ]);
    });
});

describe(`a picture read back`, () => {
    const drawn = (): Uint8ClampedArray =>
        Uint8ClampedArray.from({ length: 60 * 20 * 4 }, (_, at) => (at % 4 === 3 ? 255 : ((at >> 2) * 37 + (at % 4) * 11) % 251));

    it(`is off by one part in 256 here and there, the same each time for a site and not for another`, () => {
        const [real, one, same, other] = [drawn(), drawn(), drawn(), drawn()];
        expect(touch(one, seedOf(`a.test`))).toBe(true);
        touch(same, seedOf(`a.test`));
        touch(other, seedOf(`b.test`));
        expect([...one].map((value, at) => Math.abs(value - (real[at] ?? 0))).filter((off) => off > 1)).toEqual([]);
        expect([...one]).not.toEqual([...real]);
        expect([...same]).toEqual([...one]);
        expect([...other]).not.toEqual([...one]);
    });

    it(`is what is there where nothing is drawn, one colour is, or it is all but clear`, () => {
        for (const colour of [
            [0, 0, 0, 0],
            [12, 200, 7, 255],
        ]) {
            const flat = Uint8ClampedArray.from({ length: 400 }, (_, at) => colour[at % 4] ?? 0);
            expect(touch(flat, seedOf(`a.test`))).toBe(false);
            expect([...flat]).toEqual(Array.from({ length: 400 }, (_, at) => colour[at % 4] ?? 0));
        }
        const faint = drawn().map((value, at) => (at % 4 === 3 ? 60 : value));
        expect(touch(faint, seedOf(`a.test`))).toBe(false);
        expect(touch(new Uint8ClampedArray([9, 9, 9, 255]), seedOf(`a.test`))).toBe(false);
    });
});

describe(`the computer`, () => {
    it(`is never more than it is`, () => {
        for (let by = 0; by < 40; by += 1) {
            expect([4, 6, 8, 12, 16]).toContain(lesser([4, 6, 8, 12, 16, 20, 24, 32], 16, by));
        }
        expect(lesser([4, 8], 2, 7)).toBe(2);
    });

    it(`has its maker's most common card, said as the browser says one`, () => {
        expect(commonCard(`ANGLE (NVIDIA, NVIDIA GeForce RTX 5080 Laptop GPU (0x00002C59) Direct3D11 vs_5_0 ps_5_0, D3D11)`)).toBe(
            `ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
        );
        expect(commonCard(`ANGLE (Intel, Intel(R) Graphics (0x00007D67) Direct3D11 vs_5_0 ps_5_0, D3D11-32.0.101.6078)`)).toBe(
            `ANGLE (Intel, Intel(R) UHD Graphics (0x00009BC4) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
        );
        expect(commonCard(`Apple GPU`)).toBe(`Apple GPU`);
    });
});

describe(`sound read back`, () => {
    it(`is a hair quieter, once however often it is read, and silence is silence`, () => {
        class AudioBuffer {
            private readonly sound = Float32Array.from([0, 0.5, -1]);
            getChannelData(_which: number): Float32Array {
                return this.sound;
            }
            copyFromChannel(to: Float32Array, _which: number): void {
                to.set(this.sound);
            }
        }
        class AnalyserNode {
            getByteTimeDomainData(to: Uint8Array): void {
                to.set([128, 228, 28]);
            }
        }
        Object.assign(globalThis, { AudioBuffer, AnalyserNode });
        const patches = new Patches();
        disguiseSound(patches, () => seedOf(`a.test`));
        const buffer = new AudioBuffer();
        const first = [...buffer.getChannelData(0)];
        const copy = new Float32Array(3);
        buffer.copyFromChannel(copy, 0);
        expect([...buffer.getChannelData(0)]).toEqual(first);
        expect([...copy]).toEqual(first);
        expect(first[0]).toBe(0);
        expect(first[2]).toBeGreaterThan(-1);
        expect(first[2]).toBeLessThanOrEqual(-0.999);
        const wave = new Uint8Array(3);
        new AnalyserNode().getByteTimeDomainData(wave);
        expect([...wave]).toEqual([128, 227, 29]);
        patches.undo();
        expect([...new AudioBuffer().getChannelData(0)]).toEqual([0, 0.5, -1]);
    });
});

describe(`what a page finds`, () => {
    const cores = Object.getOwnPropertyDescriptor(Navigator.prototype, `hardwareConcurrency`);
    const given: Given = { on: true, sites: {}, secret: `secret`, word: `word-of-mine` };
    beforeEach(() =>
        Object.defineProperty(Navigator.prototype, `hardwareConcurrency`, {
            configurable: true,
            enumerable: true,
            get() {
                if (!(this instanceof Navigator)) {
                    throw new TypeError(`Illegal invocation`);
                }
                return 24;
            },
        }),
    );
    afterEach(() => {
        disguise({ ...given, on: false });
        Object.defineProperty(Navigator.prototype, `hardwareConcurrency`, cores ?? {});
    });
    const signal = (): unknown => (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl;

    it(`says it is not to be sold, and as many processors each time it runs`, () => {
        disguise(given);
        const told = navigator.hardwareConcurrency;
        expect(signal()).toBe(true);
        expect([4, 6, 8, 12, 16, 20, 24]).toContain(told);
        disguise(given);
        expect(navigator.hardwareConcurrency).toBe(told);
        const get = Object.getOwnPropertyDescriptor(Navigator.prototype, `hardwareConcurrency`)?.get;
        expect(() => get?.call({})).toThrow(TypeError);
    });

    it(`is all as it was once its site is let through`, () => {
        disguise(given);
        disguise({ ...given, sites: { [location.hostname]: false } });
        expect(signal()).toBeUndefined();
        expect(navigator.hardwareConcurrency).toBe(24);
    });

    it(`is a site's own: others are told others`, () => {
        const told = new Set<number>();
        for (const page of [`a.test`, `b.test`, `c.test`, `d.test`, `e.test`, `f.test`, `g.test`, `h.test`]) {
            disguise({ ...given, page });
            told.add(navigator.hardwareConcurrency);
        }
        expect(told.size).toBeGreaterThan(2);
    });
});
