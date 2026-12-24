import { placeOf } from "../ripgrep.js";
import { nestsQuantifiers } from "../search-read.js";

// Which patterns the search refuses to run: a repeated group that itself repeats, read the way the engine reads it.

describe(`nestsQuantifiers`, () => {
    it(`finds a repeated group whose body repeats, however deep`, () => {
        expect([`(a+)+$`, `(\\w*\\s?)*`, `(x{2,})+`, `((ab)+c)*`, `(?:a*b)+`, `(a+?)+`].map(nestsQuantifiers)).toEqual([
            true,
            true,
            true,
            true,
            true,
            true,
        ]);
    });

    it(`passes a pattern that repeats only once at each depth`, () => {
        expect([`a+b+`, `(ab)+`, `(a+)?`, `(a+b)`, `[(+]+`, `\\(a+\\)+`, `\\w+@\\w+\\.com`, `(a|b){2}`].map(nestsQuantifiers)).toEqual([
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false,
        ]);
    });
});

describe(`placeOf`, () => {
    // Windows reaches a distro's files through a share; the search runs inside the distro, at its own path.
    it(`reads a WSL share as its distro and the path inside it`, () => {
        expect(placeOf(`\\\\wsl.localhost\\archlinux\\home\\me\\repo`, `win32`)).toEqual({ kind: `wsl`, distro: `archlinux`, path: `/home/me/repo` });
        expect(placeOf(`\\\\wsl$\\Ubuntu-24.04\\srv\\app\\`, `win32`)).toEqual({ kind: `wsl`, distro: `Ubuntu-24.04`, path: `/srv/app` });
        expect(placeOf(`\\\\?\\UNC\\WSL.LOCALHOST\\arch\\`, `win32`)).toEqual({ kind: `wsl`, distro: `arch`, path: `/` });
        expect(placeOf(`//wsl.localhost/arch/home`, `win32`)).toEqual({ kind: `wsl`, distro: `arch`, path: `/home` });
    });

    it(`leaves every other folder to this computer's own search`, () => {
        expect(placeOf(`C:\\Users\\me\\repo`, `win32`)).toEqual({ kind: `native` });
        expect(placeOf(`\\\\server\\share\\repo`, `win32`)).toEqual({ kind: `native` });
        expect(placeOf(`\\\\wsl.localhost\\arch\\home`, `linux`)).toEqual({ kind: `native` });
    });
});
