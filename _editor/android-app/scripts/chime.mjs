#!/usr/bin/env node
// Writes the sound an agent's alert makes in the app from the web's own (chimeSound.ts: the phrase, and the room it is
// played in as chimes.ts mixes it) into res/raw/alert.wav. With `--check` it writes nothing and fails when the file is stale.
//
//   node _editor/android-app/scripts/chime.mjs [--check]
import { resolve } from "node:path";
import { repoRoot } from "../../../_tools/constants/src/node.mjs";
import { renderPhrase, renderRoom, SPACE } from "../../web/src/workbench/browser-tab/chimeSound.ts";
import { emit } from "./lib/generated.mjs";

// Twice over what the phrase holds, which is low-passed at 2.6 kHz.
const RATE = 16_000;
// Its last bar's room has died by then.
const SECONDS = 2.2;
// As loud as a phone's own sounds are cut: the web's peak is a share of the media volume, this plays at the notification one's.
const PEAK = 0.7;

// What a ConvolverNode scales a room to by default (Web Audio's equal-power normalization).
const roomGain = (channels) => {
    let power = 0;
    for (const channel of channels) {
        for (const sample of channel) {
            power += sample * sample;
        }
    }
    const root = Math.sqrt(power / (channels.length * channels[0].length));
    return ((1 / Math.max(root, 0.000125)) * 0.00125 * 44_100) / RATE;
};

const sung = () => {
    const dry = renderPhrase(`alert`, RATE);
    const room = renderRoom(RATE);
    const wet = (SPACE * roomGain(room)) / 2;
    const out = new Float64Array(Math.round(SECONDS * RATE));
    for (let index = 0; index < out.length; index++) {
        let echo = 0;
        for (let back = Math.max(0, index - dry.length + 1); back <= Math.min(index, room[0].length - 1); back++) {
            echo += (room[0][back] + room[1][back]) * dry[index - back];
        }
        out[index] = (dry[index] ?? 0) + echo * wet;
    }
    return out;
};

const wave = (samples) => {
    const loudest = samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
    const fade = Math.round(0.2 * RATE);
    const file = Buffer.alloc(44 + samples.length * 2);
    file.write(`RIFF`, 0, `latin1`);
    file.writeUInt32LE(file.length - 8, 4);
    file.write(`WAVEfmt `, 8, `latin1`);
    file.writeUInt32LE(16, 16);
    file.writeUInt16LE(1, 20);
    file.writeUInt16LE(1, 22);
    file.writeUInt32LE(RATE, 24);
    file.writeUInt32LE(RATE * 2, 28);
    file.writeUInt16LE(2, 32);
    file.writeUInt16LE(16, 34);
    file.write(`data`, 36, `latin1`);
    file.writeUInt32LE(samples.length * 2, 40);
    samples.forEach((sample, index) => {
        const end = Math.min(1, (samples.length - index) / fade);
        file.writeInt16LE(Math.round((sample / loudest) * PEAK * end * 32_767), 44 + index * 2);
    });
    return file;
};

const root = repoRoot(import.meta.url);
const path = resolve(import.meta.dirname, `../app/src/main/res/raw/alert.wav`);
process.exitCode = emit(new Map([[path, wave(sung())]]), {
    check: process.argv.includes(`--check`),
    command: `node _editor/android-app/scripts/chime.mjs`,
    root,
});
