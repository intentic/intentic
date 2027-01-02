import { nativePlace } from "../place.js";

const OUTPUT_CAP = 256 * 1024;

test(`nativePlace.run keeps the exact last 256 KiB across multi-chunk output and delivers every line`, async () => {
    const place = nativePlace();
    const lines: string[] = [];
    // Emit 160 chunks of 4 KiB each (640 KiB total), each tagged with its chunk index so exact tail order is verified.
    const script = [
        `const pad = "x".repeat(4080);`,
        `for (let i = 0; i < 160; i += 1) {`,
        `  process.stdout.write(String(i).padStart(4, "0") + ":" + pad + "\\n");`,
        `}`,
    ].join(` `);
    const ran = await place.run([process.execPath, `-e`, script], { onLine: (line) => lines.push(line) });
    expect(ran.code).toBe(0);
    expect(ran.stdout.length).toBe(OUTPUT_CAP);
    expect(lines).toHaveLength(160);
    expect(lines[0]?.startsWith(`0000:`)).toBe(true);
    expect(lines.at(-1)?.startsWith(`0159:`)).toBe(true);

    const expected = Array.from({ length: 160 }, (_, index) => `${String(index).padStart(4, `0`)}:${`x`.repeat(4080)}\n`)
        .join(``)
        .slice(-OUTPUT_CAP);
    expect(ran.stdout).toBe(expected);

    const missing = await place.run([`/definitely-missing-binary-for-host-agents-test`]);
    expect(missing.code).toBeNull();
    expect(missing.stderr.length).toBeGreaterThan(0);
});
