import { PassThrough } from "node:stream";
import { outputTail } from "./child-output.js";

// Data events arrive on a later tick than the write that caused them.
const flushed = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("a tail keeps the last characters of every stream it follows, each decoded across its own chunks", async () => {
    const tail = outputTail(8);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    tail.follow(stdout);
    tail.follow(stderr);
    tail.follow(null);
    const accented = Buffer.from("é");

    stderr.write(accented.subarray(0, 1));
    await flushed();
    stdout.write("ab");
    await flushed();
    stderr.write(accented.subarray(1));
    await flushed();
    tail.append(" gone");

    expect(tail.text()).toBe("abé gone");
    tail.append("!");
    expect(tail.text()).toBe("bé gone!");
});

test("a tail cut through a surrogate pair drops the orphaned half", () => {
    const tail = outputTail(3);
    tail.append("a😀bc");
    expect(tail.text()).toBe("bc");
});
