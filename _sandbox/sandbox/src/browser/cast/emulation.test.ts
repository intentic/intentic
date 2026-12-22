import { DeviceSchema, EmulateMessageSchema } from "./emulation.js";

/* What the socket accepts as a device. */

describe("what an emulate may say", () => {
    test("a device with its size, mobile and an optional user agent, or no device at all", () => {
        expect(EmulateMessageSchema.safeParse({ type: "emulate" }).success).toBe(true);
        expect(EmulateMessageSchema.safeParse({ type: "emulate", device: { width: 390, height: 844, mobile: true } }).success).toBe(true);
        expect(EmulateMessageSchema.safeParse({ type: "emulate", device: { width: 390, height: 844, mobile: true, userAgent: "Phone/1" } }).success).toBe(true);
    });

    test("a size that is not a whole positive number of pixels, a missing flag or an empty user agent is refused", () => {
        expect(DeviceSchema.safeParse({ width: 390.5, height: 844, mobile: true }).success).toBe(false);
        expect(DeviceSchema.safeParse({ width: 0, height: 844, mobile: true }).success).toBe(false);
        expect(DeviceSchema.safeParse({ width: "390", height: 844, mobile: true }).success).toBe(false);
        expect(DeviceSchema.safeParse({ width: 390, height: 844 }).success).toBe(false);
        expect(DeviceSchema.safeParse({ width: 390, height: 844, mobile: true, userAgent: "" }).success).toBe(false);
        expect(EmulateMessageSchema.safeParse({ type: "emulate", device: null }).success).toBe(false);
    });
});
