// HOW FAST INTENTIC OS IS, for /os/. How each figure was taken, and what it does not say, is _hosts/os/test/measured.md; the
// memory is _hosts/os/test/limits.json itself, which every release is tested against (os-page.test.ts holds the two equal).

export const measuredOn = {
    machine: "ASUS ROG G731GV",
    parts: "an Intel i7-9750H, an NVIDIA RTX 2060 and 16 GB of memory",
    receipts: "https://github.com/intentic/intentic/blob/main/_hosts/os/test/measured.md",
} as const;

/** Seconds after the kernel starts, one start on 31 December 2026. The PC's own firmware comes before it. */
export const osBoot = [
    { at: 1.1, name: "Docker is up" },
    { at: 2.6, name: "Sandboxes start" },
    { at: 4.2, name: "The browser is up" },
] as const;

/** Frames a second in Xonotic's own benchmark, 1920×1080 on its ultra settings: the middle of seven runs alone, and of three
 *  beside another sandbox that kept `threads` of the twelve busy. `screen` is what the laptop's own screen can show. */
export const osGame = { alone: 374, beside: 320, threads: 4, screen: 144 } as const;

/** Megabytes in use with nobody at the PC, without the file cache, which is given back when it is needed. */
export const osMemory = [
    { name: "Browser", megabytes: 334 },
    { name: "Desktop app", megabytes: 190 },
    { name: "Kernel", megabytes: 75 },
    { name: "Screen", megabytes: 69 },
    { name: "The rest", megabytes: 77 },
] as const;
export const osMemoryWithoutScreen = 124;
