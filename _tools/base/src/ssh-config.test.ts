import { withManagedInclude, withoutManagedIncludes } from "./ssh-config.js";

const PATH = "intentic-hosts/*.conf";
const ours = (path: string): boolean => path === PATH;
const LINE = `Include ${PATH}`;

test.each([LINE, `  include=${PATH}`, `INCLUDE "${PATH}"`, `${LINE}\r`, `include\t${PATH}  `])("%j is ours, however ssh lets it be spelled", (line) => {
    expect(withoutManagedIncludes(`${line}\nHost box\n`, ours)).toBe("Host box\n");
});

// The daemon once tested `config.includes(line)`, so a line the user had commented out read as present and the hosts
// it managed silently stopped resolving.
test.each([`# ${LINE}`, `Include ~/.ssh/work.conf ${PATH}`, `Host ${PATH}`, `IncludeX ${PATH}`])("%j is the user's own and stays", (line) => {
    expect(withoutManagedIncludes(`${line}\r\nHost box\r\n`, ours)).toBe(`${line}\r\nHost box\r\n`);
});

test("adding puts exactly one live include first and leaves every other line as it was, unchanged the second time", () => {
    const user = `# ${LINE}\nHost box\n    HostName 10.0.0.2\n${LINE}\n`;
    const written = `${LINE}\n# ${LINE}\nHost box\n    HostName 10.0.0.2\n`;
    expect(withManagedInclude(user, LINE, ours)).toBe(written);
    expect(withManagedInclude(written, LINE, ours)).toBe(written);
});
