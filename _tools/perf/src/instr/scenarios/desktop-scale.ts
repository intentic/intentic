import { downscale } from "@intentic/desktop-automation";
import { createHash } from "node:crypto";
import type { Scenario } from "../scenario.js";

export const scenario: Scenario = {
    what: "shrink a 3840 × 2160 desktop with flat bands and detailed rows to 1920 × 1080",
    covers: ["_devices/desktop-automation/src/png.ts#downscale"],
    setup: () => {
        const width = 3840;
        const height = 2160;
        const stride = width * 3;
        const data = new Uint8Array(stride * height);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < stride; x++) {
                data[y * stride + x] = y % 32 < 24 ? (y >> 5) * 31 + (x % 3) : (x * 7 + y * 13) ^ (x >> 3);
            }
        }
        // Independent box average of each 2 × 2 block, computed outside the measurement.
        const expected = new Uint8Array(data.length / 4);
        for (let i = 0; i < expected.length; i++) {
            const at = Math.floor(i / (stride / 2)) * stride * 2 + Math.floor((i % (stride / 2)) / 3) * 6 + (i % 3);
            expected[i] = Math.round((data[at]! + data[at + 3]! + data[at + stride]! + data[at + stride + 3]!) / 4);
        }
        const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
        const answer = digest(expected);
        return () => {
            const scaled = downscale({ width, height, data }, width / 2, height / 2);
            const hash = digest(scaled.data);
            if (scaled.width !== width / 2 || scaled.height !== height / 2 || hash !== answer) {
                throw new Error("downscale disagrees with the box average");
            }
            return hash;
        };
    },
};
