import { desktopBundleOnLoopback } from "../browser-origins.js";
import { LAN_DOOR_HEADER, LISTENER_HEADER, listenerIn, listenerOf, LOOPBACK_LISTENER, PARENT_LISTENER, throughLanDoor } from "./listener.js";
import { assertChannel } from "./proof-methods.js";

// A runner's netd marks what its parent carried down the uplink `parent` (netd proxy.blood `stamp_listener`): never the
// machine's own loopback, so nothing a loopback request may do follows from it.
describe("a request from a runner's parent", () => {
    test("is not the loopback port: the host proof is refused on it", () => {
        expect(() => assertChannel(["host"], LOOPBACK_LISTENER)).not.toThrow();
        expect(() => assertChannel(["host"], PARENT_LISTENER)).toThrow("loopback port");
        expect(() => assertChannel(["passkey"], PARENT_LISTENER)).not.toThrow();
    });

    test("does not admit the desktop app's bundled page", () => {
        expect(desktopBundleOnLoopback("tauri://localhost", LOOPBACK_LISTENER)).toBe(true);
        const origins = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
        expect(origins.some((origin) => desktopBundleOnLoopback(origin, PARENT_LISTENER))).toBe(false);
    });
});

// `ic sandbox code --lan` forwards another device's requests to the loopback port, each marked by its door: netd stamps no
// listener on them, and a stamp that were there anyway is not believed, so nothing a loopback request may do follows.
describe("a request through the LAN door", () => {
    const headers = (entries: Record<string, string>) => (name: string) => entries[name];

    test("is not the loopback port, even with a loopback stamp", () => {
        const stamped = { [LISTENER_HEADER]: LOOPBACK_LISTENER };
        expect(listenerOf(headers(stamped))).toBe(LOOPBACK_LISTENER);
        expect(listenerOf(headers({ ...stamped, [LAN_DOOR_HEADER]: "1" }))).toBeUndefined();
        expect(listenerIn(new Headers({ ...stamped, [LAN_DOOR_HEADER]: "1" }))).toBeUndefined();
        expect(() => assertChannel(["host"], listenerOf(headers({ ...stamped, [LAN_DOOR_HEADER]: "1" })))).toThrow("loopback port");
    });

    test("is told apart, for the editor copy it serves", () => {
        expect(throughLanDoor(headers({ [LAN_DOOR_HEADER]: "1" }))).toBe(true);
        expect(throughLanDoor(headers({}))).toBe(false);
    });
});
