import { sessionOf, statOf } from "./session-processes.js";

describe("the session a /proc stat line names", () => {
    test("is the fourth field after the comm, whatever the comm holds", () => {
        expect(sessionOf("4242 (bun) S 4200 4242 4100 0 -1 4194560")).toBe(4100);
        expect(sessionOf("4242 (a (weird) name) S 4200 4242 4100 0 -1 4194560")).toBe(4100);
    });

    test("is nothing for a process that is gone or a line that is not one", () => {
        expect(sessionOf("")).toBeUndefined();
        expect(sessionOf("4242 (bun) S")).toBeUndefined();
    });
});

describe("what a /proc stat line says of a process's place in its terminal", () => {
    test("reads parent, group, session and the terminal's foreground group past the last parenthesis", () => {
        // pid (comm) state ppid pgrp session tty_nr tpgid flags
        expect(statOf("4242 (cargo) S 4200 4242 4100 34816 4242 4194560")).toEqual({ comm: "cargo", ppid: 4200, pgrp: 4242, session: 4100, tpgid: 4242 });
        expect(statOf("4242 (a (weird) name) S 4200 4242 4100 0 -1 4194560")).toEqual({
            comm: "a (weird) name",
            ppid: 4200,
            pgrp: 4242,
            session: 4100,
            tpgid: -1,
        });
    });

    test("is nothing for a process that is gone or a line cut short", () => {
        expect(statOf("")).toBeUndefined();
        expect(statOf("4242 (bun) S 4200 4242 4100")).toBeUndefined();
    });
});
