import { bottleneck, DIRECT, parseLink, slices } from "./link.js";

it("reads direct and <rate>mbit-<rtt>ms, and refuses anything else", () => {
    expect(parseLink("direct")).toBe(DIRECT);
    expect(parseLink("2.5mbit-120ms")).toEqual({ name: "2.5mbit-120ms", mbps: 2.5, rttMs: 120 });
    expect(() => parseLink("10mbps")).toThrow("a link is");
    expect(() => parseLink("0mbit-40ms")).toThrow("above zero");
});

it("a bottleneck serializes each chunk behind what it still holds, then delays it", () => {
    const link = bottleneck(10, 20);
    // 12,500 bytes at 10 Mbit/s is 10 ms on the wire.
    expect(link.arrival(12_500, 100)).toBe(130);
    // Handed over at 105, it waits until 110 for the wire.
    expect(link.arrival(12_500, 105)).toBe(140);
    expect(link.backlogBytes(110)).toBe(12_500);
    expect(link.msUntilBacklog(2500, 110)).toBe(8);
    expect(link.backlogBytes(125)).toBe(0);
    // Handed over after the link went idle, it starts at once.
    expect(link.arrival(1250, 200)).toBe(221);
});

it("an uncapped link only delays", () => {
    const link = bottleneck(null, 30);
    expect(link.arrival(10_000_000, 5)).toBe(35);
    expect(link.backlogBytes(5)).toBe(0);
});

it("a chunk is cut into slices with nothing lost, the last one short", () => {
    expect(slices(10_000, 4096)).toEqual([[0, 4096], [4096, 8192], [8192, 10_000]]);
    expect(slices(0, 4096)).toEqual([]);
});
