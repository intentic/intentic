import { decodeAnswers, encodeQuery } from "./exit-dns.js";

// The hand-rolled DNS codec, needed since Node's resolver can't be told a source address: what a real resolver sends
// back includes compression pointers and CNAMEs.

const A = 1;
const CNAME = 5;
const AAAA = 28;

const uint16 = (...values: number[]): Buffer => Buffer.from(values.flatMap((value) => [value >> 8, value & 0xff]));

// 0xc00c is a compression pointer back to the question name, which real servers send.
const answer = (type: number, data: readonly number[]): Buffer => Buffer.concat([uint16(0xc00c, type, 1, 0, 60, data.length), Buffer.from(data)]);

// A response to a question about `example.com`, the flags carrying its result code.
const response = (flags: number, ...answers: Buffer[]): Buffer =>
    Buffer.concat([uint16(0x1234, flags, 1, answers.length, 0, 0), encodeQuery(0, "example.com", A).subarray(12), ...answers]);

test("a query asks for recursion and exactly one name, as length-prefixed labels", () => {
    const query = Buffer.concat([uint16(0x1234, 0x0100, 1, 0, 0, 0), Buffer.from([1, 0x61, 2, 0x62, 0x63, 0]), uint16(A, 1)]);
    expect(encodeQuery(0x1234, "a.bc", A)).toEqual(query);
    // A trailing dot names the same host; encoding it as a label would be an illegal zero-length label.
    expect(encodeQuery(0x1234, "a.bc.", A)).toEqual(query);
});

test.each(["a..b", `${"x".repeat(64)}.com`])("a hostname DNS cannot carry is refused rather than mangled: %s", (host) => {
    expect(() => encodeQuery(1, host, A)).toThrow(/resolvable hostname/);
});

test.each([
    ["an A record past a compressed name", [answer(A, [93, 184, 216, 34])], ["93.184.216.34"]],
    ["an AAAA record", [answer(AAAA, [0x26, 0x06, 0x28, 0, ...Array.from({ length: 11 }, () => 0), 1])], ["2606:2800:0:0:0:0:0:1"]],
    // Real resolvers put the CNAME before the address for a CDN-fronted host.
    ["an address behind a CNAME", [answer(CNAME, [3, 0x63, 0x64, 0x6e, 0]), answer(A, [1, 2, 3, 4])], ["1.2.3.4"]],
    ["a record cut short", [answer(A, [1, 2, 3, 4]), answer(A, [5, 6, 7, 8]).subarray(0, 13)], ["1.2.3.4"]],
])("%s decodes", (_name, answers, addresses) => {
    expect(decodeAnswers(response(0x8180, ...answers))).toEqual(addresses);
});

test.each([
    // NXDOMAIN is a fact about the destination, not a fault in the exit.
    ["no such host", response(0x8183)],
    ["error 2", response(0x8182)],
    ["short DNS response", Buffer.alloc(4)],
    ["truncated DNS name", Buffer.concat([uint16(1, 0x8180, 1, 0, 0, 0), Buffer.from([5, 1, 2])])],
])("%s is what a bad response says", (message, bytes) => {
    expect(() => decodeAnswers(bytes)).toThrow(message);
});
