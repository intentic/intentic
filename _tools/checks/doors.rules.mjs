// The door checks, one rule per manifest id (lib/file-rules.mjs says what a rule holds and runs them): which files each
// reads, the shapes that reach past its door, and the door to use instead.
import { primitiveTiers } from "./lib/primitive-copies.mjs";
import { TEST_FILE } from "./lib/repo.mjs";

const SURFACES = /^(?:_editor\/(?:web|desktop-app|share-viewer)\/src|_extensions\/[^/]+\/src)\//;
const SOURCE = /\.(?:ts|mts|tsx|js|mjs|vue)$/;
const FIXTURE = /\/(?:testing|fixtures?)\/|\.testing\.ts$|\/testing\.ts$/;
// Everything drawn: the editor's packages and the extensions.
const UI_AREAS = /^_(?:editor|extensions)\//;
// The editor's surfaces (the web app, the desktop shell, the share viewer) and every extension, outside tests.
const surface = (path) => SURFACES.test(path) && SOURCE.test(path) && !TEST_FILE.test(path) && !FIXTURE.test(path);

// The base library's labels are English and fixed ("1.4 MB", "90s"): right for the daemon and the CLIs, which have no
// reader's language, and wrong on a screen that has one.
const BASE_IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@intentic\/base(?:\/[\w-]+)?["']/g;
const BASE_LABELS = new Map([
    [`sizeLabel`, `formatBytes`],
    [`briefDuration`, `formatElapsed`],
]);

// ONE FORMATTER PER CONCEPT, AND IT IS THE KIT'S. Every number and date a reader sees goes through the UI kit's
// format.ts (`@intentic/ui/format`; `@intentic/extension-ui/format` in an extension): relative time, a span of time,
// money, a count exact or compact, bytes, a percentage, a date. Each follows the language the app is in and re-renders
// when it changes, and each has one rounding rule. A hand-made formatter is how the editor came to say "2h" in a chat
// tab and "1h ago" in the Inbox for the same 90 minutes, and English in a Polish window.
//
// Refused in the editor's surfaces (the web app, the desktop shell, the share viewer) and every extension, outside tests:
//   1. `.toLocaleString(` / `.toLocaleDateString(` / `.toLocaleTimeString(`: the browser's language, not the app's.
//   2. `new Intl.NumberFormat(` / `new Intl.DateTimeFormat(` / `Intl.RelativeTimeFormat`: a formatter frozen where built.
//   3. `sizeLabel` / `briefDuration` imported from `@intentic/base`: fixed English labels meant for the daemon and CLIs.
//
// A site that is right to do it (a machine format, a prompt for an agent, a zone's offset) says why with
// `// allow(format-tiers): <reason>`. time-zones.mjs keeps its own date rule for the rest of the repository.
const formatTiers = {
    subjects: surface,
    // Prose is not a call site: the comments this repo writes quote the very shapes it bans.
    comments: `lines`,
    // The platform's own formatters. Each one reads the BROWSER's language (or a tag spelled at the site) rather than the
    // app's, builds its formatter where it stands, and so stays in the language the page booted in after a switch.
    patterns: [
        { reach: /\.toLocale(?:Date|Time)?String\(/, why: ([call]) => `${call.slice(1, -1)}() reads the browser's language, not the app's` },
        {
            reach: /new Intl\.(?:NumberFormat|DateTimeFormat)\(/,
            why: ([call]) => `${call.slice(4, -1)} built outside the kit stays in the language it was built in`,
        },
        { reach: /\bIntl\.RelativeTimeFormat\b/, why: () => `a relative time built outside the kit: timeAgo already says it in every language` },
    ],
    find: (text) =>
        [...text.matchAll(BASE_IMPORT)].flatMap((match) =>
            match[1]
                .split(`,`)
                .map(
                    (part) =>
                        part
                            .trim()
                            .replace(/^type\s+/, ``)
                            .split(/\s+as\s+/)[0],
                )
                .filter((name) => BASE_LABELS.has(name))
                .map((name) => ({
                    index: match.index + match[0].indexOf(name),
                    why: `${name} from @intentic/base is English and fixed; the kit's ${BASE_LABELS.get(name)} follows the reader's language`,
                })),
        ),
    sort: true,
    heading: `a number or a date formatted by hand where the reader's language should say it: use the kit's formatter (@intentic/ui/format, or @intentic/extension-ui/format in an extension: formatCount, formatCompact, formatMoney, formatElapsed, formatBytes, formatPercent, timeAgo, formatDate…), or say at the site why it must stay with \`// allow(format-tiers): <reason>\``,
};

const DAEMON = `_sandbox/sandbox/src/`;
const DAEMON_CODE = /\.(ts|mts|js|mjs)$/;
// A suite starts processes to stand the code up, and a fixture module is part of the suite.
const DAEMON_EXEMPT = /(\.(test|bench)\.[cm]?[jt]s$|(^|\/)testing\.ts$|\.testing\.ts$|\.d\.[cm]?ts$)/;

// The modules whose job is starting processes, each for a reason about what it IS, not about one call being awkward.
const SUPERVISORS = new Map([
    // spawnAs itself: the one raw spawn, which puts the child in its class before returning it.
    [`${DAEMON}workload/workload-class.ts`, `spawnAs`],
    // The tmux client every visible run, pane and session goes through; tmux, not the daemon, is those processes' parent.
    [`${DAEMON}terminal/terminal-run.ts`, `the tmux client`],
]);

// Where a daemon module starts a process by hand: a `node:child_process` spawn/exec/execFile (or a sync twin) called
// directly, or exec/execFile promisified into a local. Read by shape, like every check here: the import names which
// locals are child_process's, so an alias (`spawn as nodeSpawn`) and a namespace (`cp.spawn`) are followed, and a
// type-only import is not a use.

// The calls that start a process outside workload/run-check.ts and spawnAs.
const STARTERS = new Set([`spawn`, `spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync`]);

const CHILD_PROCESS_IMPORT = /import\s+(type\s+)?([^;]*?)\s+from\s+["'](?:node:)?child_process["']/g;
const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`);

// The locals one file binds to the `wanted` names a module exports (its import read by `pattern`: the `type` keyword,
// then the clause), and the namespaces it binds the module to.
const bindingsOf = (text, pattern = CHILD_PROCESS_IMPORT, wanted = STARTERS) => {
    const named = new Map();
    const namespaces = [];
    for (const match of text.matchAll(pattern)) {
        if (match[1] !== undefined) {
            continue;
        }
        const clause = match[2];
        const star = /\*\s+as\s+([\w$]+)/.exec(clause);
        if (star !== null) {
            namespaces.push(star[1]);
        }
        const fallback = /^([\w$]+)\s*(?:,|$)/.exec(clause.trim());
        if (fallback !== null) {
            namespaces.push(fallback[1]);
        }
        const braces = /\{([^}]*)\}/.exec(clause);
        for (const entry of braces === null ? [] : braces[1].split(`,`)) {
            const spec = entry.trim();
            if (spec === `` || spec.startsWith(`type `)) {
                continue;
            }
            const [imported, local = imported] = spec.split(/\s+as\s+/).map((part) => part.trim());
            if (wanted.has(imported)) {
                named.set(local, imported);
            }
        }
    }
    return { named, namespaces };
};

// Every hand-started process in one file, read off the comment-blanked `code` by the bindings `text` imports.
const processStarts = (code, text) => {
    const { named, namespaces } = bindingsOf(text);
    const found = [];
    for (const [local, imported] of named) {
        // promisify(execFile) is one finding; the local it makes is that finding's, not another.
        for (const match of code.matchAll(new RegExp(String.raw`\bpromisify\(\s*${escaped(local)}\s*\)`, `g`))) {
            found.push({ index: match.index, why: `promisify(${imported})` });
        }
        for (const match of code.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped(local)}\s*\(`, `g`))) {
            found.push({ index: match.index, why: `${imported}()` });
        }
    }
    for (const namespace of namespaces) {
        for (const match of code.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped(namespace)}\.(\w+)\s*\(`, `g`))) {
            if (STARTERS.has(match[1])) {
                found.push({ index: match.index, why: `${match[1]}()` });
            }
        }
    }
    return found;
};

// The daemon starts a process to completion through one door: workload/run-check.ts's runCheck (its own process
// group killed whole at a deadline or an abort, in a workload class, output capped) for a command it waits on, spawnAs
// (workload/workload-class.ts) for one it supervises, and @intentic/base/git's `exec` / `forkedExec` for a short call
// (git, a probe). A hand-rolled `promisify(execFile)` or a bare `node:child_process` spawn/exec/execFile/execSync in
// _sandbox/sandbox/src is how every copy runCheck replaced began: the shell alone killed at the deadline, its children
// left holding the pipe, no class, so the work kept the daemon's own OOM rank. A site that is right says why with
// `// allow(process-tiers): <reason>` (lib/allow.mjs).
const processTiers = {
    subjects: (path) => path.startsWith(DAEMON) && DAEMON_CODE.test(path) && !DAEMON_EXEMPT.test(path) && !SUPERVISORS.has(path),
    standing: true,
    // Comment lines and blocks blanked to spaces, so prose naming a call is not one and every index keeps its line.
    comments: `leading`,
    find: (text, path, { code }) => processStarts(code, text),
    sort: true,
    heading: `a process started by hand in the daemon: runCheck (workload/run-check.ts) for a command it waits on, spawnAs for one it supervises, @intentic/base/git's exec or forkedExec for a short call, or say why with // allow(process-tiers): <reason>`,
};

/** A status colour at an opacity, behind any variant prefixes. */
const TINT =
    /(?<![\w-])(?:[\w@[\]&>*:/-]+:)?!?(?:bg|border(?:-[xytblrse])?|ring|outline|decoration|from|via|to|shadow|fill|stroke|text|divide)-(?:success|warning|danger|info)\/\d+(?![\w/])/gu;

/** A wash mixed from the ink. Past two fifths a mix is a mark drawn in ink, a chart's step or a cut, and not a ground. */
const INK_WASH = /color-mix\(in[ _]\w+,[ _]?var\(--color-content\)[ _](?:[1-3]?\d)(?:\.\d+)?%/gu;

/** The one file allowed to spell a strength. */
const TONE_HOME = `_editor/ui/src/lib/tone.ts`;

// The app has one tone vocabulary (_editor/ui/src/lib/tone.ts), and a tone at a strength is spelled only there. Refuses
// a status colour with an opacity written anywhere else in the editor or a first-party extension: `bg-danger/10`,
// `border-warning/40`, `hover:bg-success/15`, `decoration-danger/70`. Before the kit had one, 147 of them in 78 files
// came to seven fill strengths and six rim strengths, so two boxes that both meant "danger" rarely agreed on how
// loudly. A plain ink (`text-danger`) or a solid fill (`bg-warning`) is a token, not a strength, and is not this
// gate's business.
//
// The fix is a name, not a number: `toneTint(tone, "strong" | "soft")` for a tinted box's colours, `toneWash(tone)`
// for a glyph's disc, `toneHover(tone)` for a control that turns the tone under the pointer, `diffMark(mark)` for a diff, or
// <Notice>/<StatusBadge>, which already wear them. A strength that is the component's own rather than a tone's says
// why at the site with `allow(tones): <reason>`.
const tones = {
    subjects: (path) => UI_AREAS.test(path) && /\.(?:vue|ts|mts|css)$/u.test(path) && path !== TONE_HOME && !/\.(?:test|spec)\.ts$/u.test(path) && !path.includes(`/dist/`),
    // Comments name these tokens to explain them; only code and markup count.
    comments: `markup`,
    patterns: [
        {
            reach: TINT,
            why: ([token]) =>
                `\`${token}\` writes a tone at a strength by hand: name it instead — \`toneTint(tone, "strong" | "soft")\` for a tinted box, \`toneWash(tone)\` for a glyph's disc, <StatusBadge> for a tag, \`toneHover(tone)\` for a control that turns the tone under the pointer, \`diffMark(mark)\` for a diff, or <Notice>/<StatusBadge>, which wear them already (_editor/ui/src/lib/tone.ts)`,
        },
        {
            reach: INK_WASH,
            why: ([mix]) =>
                `\`${mix}\` lays the ink down as a ground, which no look can answer: mix it from \`var(--ui-light)\` (_editor/ui/src/styles/semantic-colors.css), the one light every wash, plate and chip of a look is made of`,
        },
    ],
    heading: `a colour at a strength written by hand: a status's is named in tone.ts, and a wash is mixed from the look's light (--ui-light)`,
};

const TS_SOURCE = /\.(?:[cm]?[jt]sx?|vue)$/u;
const RUST_SOURCE = /\.rs$/u;
const BLOOD_SOURCE = /\.blood$/u;
const KOTLIN_SOURCE = /\.kts?$/u;
// The suites themselves (the wire contract's protocol/crypto, pq-suite, the phone's hkem/1 port), Blood's bindings to the
// library they are made of (awslc), the writer of the golden vectors that holds the three to one set of bytes, and this
// table, which spells the shapes.
const CRYPTO_HOMES =
    /^(?:_shared\/sandbox-contract\/src\/protocol\/crypto\/|_shared\/(?:pq-suite|awslc)\/|_devices\/android\/device\/src\/main\/kotlin\/dev\/intentic\/device\/passwords\/Hkem\.kt$|_shared\/sandbox-contract\/scripts\/write-crypto-golden\.mjs$|_tools\/checks\/doors\.rules\.mjs$)/u;
// A suite and its fixtures stand a peer's classical key up on purpose: test files, testing modules, Rust's tests/ and
// tests.rs, Gradle's test source sets. A declaration file holds no code.
const CRYPTO_EXEMPT =
    /(?:\.(?:test|spec|testing)\.[cm]?[jt]sx?$|(?:^|\/)testing\.[cm]?[jt]s$|\/(?:testing|fixtures?)\/|(?:^|\/)(?:tests?|androidTest)\/|(?:^|\/)tests?\.rs$|_tests?\.(?:rs|blood)$|\.d\.[cm]?ts$)/u;
// A module whose whole job is public-key cryptography, named in a string after `from`, `import` or `require(`.
const PK_MODULE = String.raw`["'\x60](@noble\/(?:curves|post-quantum|ed25519|ed448|secp256k1)|tweetnacl(?:-[\w-]+)?|libsodium(?:-[\w-]+)?|sodium-(?:native|plus)|elliptic|node-forge|web-push)(?:\/[^"'\x60]*)?["'\x60]`;
const SUITES = `hkem/1 encrypts to a key and hsig/1 signs, each with a post-quantum half`;

const NODE_CRYPTO_IMPORT = /import\s+(type\s+)?([^;]*?)\s+from\s+["'](?:node:)?crypto["']/g;
const ONE_SHOT = new Set([`sign`, `verify`]);

// node:crypto's one-shot `sign` and `verify` are public-key whatever they are handed (Ed25519 with no hash, RSA, ECDSA
// or DSA with one), so every call counts, under whatever local name or namespace the file imported them by.
const nodeCryptoSignatures = (code) => {
    const { named, namespaces } = bindingsOf(code, NODE_CRYPTO_IMPORT, ONE_SHOT);
    const why = (imported) => `node:crypto's ${imported} is a classical signature alone (Ed25519, RSA or ECDSA): ${SUITES}`;
    const found = [...named].flatMap(([local, imported]) =>
        [...code.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped(local)}\s*\(`, `g`))].map((match) => ({ index: match.index, why: why(imported) })),
    );
    for (const namespace of namespaces) {
        for (const match of code.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped(namespace)}\.(sign|verify)\s*\(`, `g`))) {
            found.push({ index: match.index, why: why(match[1]) });
        }
    }
    return found;
};

// EVERY PUBLIC-KEY USE TAKES A NAMED SUITE: hkem/1 to encrypt to a key or
// agree one, hsig/1 to sign, hsig-root/1 for a key that anchors others. A curve alone falls to a quantum computer and a
// post-quantum scheme alone rests on younger assumptions; each suite takes both, in one home per language that the
// golden vectors hold to the same bytes. A raw primitive anywhere else is how a classical-only key comes back.
//
// Refused outside those homes, tests and the golden writer, read by shape with comments blanked:
//   1. TypeScript and JavaScript: node:crypto making a curve's or RSA's key pair, agreeing a key (`diffieHellman`,
//      ECDH), signing or verifying one-shot with no hash (Ed25519) or an RSA/ECDSA hash, `createSign`/`createVerify`,
//      RSA encryption; WebCrypto asked for an ECDH, ECDSA, X25519, Ed25519 or RSA key; and a value import of a
//      public-key library (@noble/curves, @noble/post-quantum, tweetnacl, libsodium, elliptic, node-forge, web-push).
//   2. Rust: ring's and aws-lc-rs's agreement, signature, kem and rsa modules, and the dalek, RustCrypto curve and
//      post-quantum crates by path.
//   3. Blood: awslc's Ed25519, X25519, ML-KEM and ML-DSA functions (`awslc.ed25519_verify(`).
//   4. Kotlin: BouncyCastle's agreements, signers and post-quantum classes, and JCA's KeyAgreement, KeyPairGenerator,
//      Signature and RSA Cipher.
// What the world fixes (WebAuthn, ACME and WebPKI, Web Push, Google's and Apple's JWTs, SSH keys, Windows Hello,
// minisign, a version-1 form still read or written for an older peer) says so at the site with
// `// allow(crypto-primitives): <why>` (rule 7).
const cryptoPrimitives = {
    subjects: (path) => (TS_SOURCE.test(path) || RUST_SOURCE.test(path) || BLOOD_SOURCE.test(path) || KOTLIN_SOURCE.test(path)) && !CRYPTO_HOMES.test(path) && !CRYPTO_EXEMPT.test(path),
    comments: `code`,
    find: (text, path, { code }) => (TS_SOURCE.test(path) ? nodeCryptoSignatures(code) : []),
    sort: true,
    patterns: [
        {
            reach: /\bgenerateKeyPair(?:Sync)?\(\s*["'`](x25519|ed25519|x448|ed448|ec|rsa|rsa-pss|dsa|dh)["'`]/gu,
            within: (path) => TS_SOURCE.test(path),
            why: ([, type]) => `node:crypto makes a classical ${type} key pair alone: ${SUITES}`,
        },
        {
            reach: /\b(?:diffieHellman|createECDH|createDiffieHellman(?:Group)?|getDiffieHellman)\(/gu,
            within: (path) => TS_SOURCE.test(path),
            why: ([call]) => `${call.slice(0, -1)} agrees a classical key alone: hkem/1 agrees one with ML-KEM-1024 beside X25519`,
        },
        {
            reach: /\b(?:create(?:Sign|Verify)|(?:public|private)(?:Encrypt|Decrypt))\(/gu,
            within: (path) => TS_SOURCE.test(path),
            why: ([call]) => `${call.slice(0, -1)} is RSA or ECDSA alone: ${SUITES}`,
        },
        {
            reach: /\bsubtle\??\.(?:generateKey|deriveBits|deriveKey|importKey|unwrapKey)\s*\([^;]{0,400}?["'`](ECDH|ECDSA|X25519|X448|Ed25519|Ed448|RSA-OAEP|RSA-PSS|RSASSA-PKCS1-v1_5)["'`]/gu,
            within: (path) => TS_SOURCE.test(path),
            why: ([, algorithm]) => `WebCrypto's ${algorithm} is classical alone: ${SUITES}`,
        },
        {
            // A static import or re-export that is not type-only, a bare import, a dynamic import and a require.
            reach: new RegExp(String.raw`\b(?:import|export)\s+(?!type\s)[^;]*?\bfrom\s*${PK_MODULE}|\bimport\s*${PK_MODULE}|\b(?:import|require)\s*\(\s*${PK_MODULE}`, `gu`),
            within: (path) => TS_SOURCE.test(path),
            why: (match) => `${match[1] ?? match[2] ?? match[3]} is public-key cryptography by hand: take hkem/1 or hsig/1 from @intentic/sandbox-contract's protocol/crypto`,
        },
        {
            reach: /\b(ring|aws_lc_rs)::(?:unstable::)?(agreement|signature|kem|rsa)\b|\b(ring|aws_lc_rs)::\{[^;]*?\b(agreement|signature|kem|rsa)\b/gu,
            within: (path) => RUST_SOURCE.test(path),
            why: (match) => `${match[1] ?? match[3]}::${match[2] ?? match[4]} is one half of a suite at most: pq-suite's hsig_root takes both, and its hkem and hsig in Blood`,
        },
        {
            reach: /\b(x25519_dalek|ed25519_dalek|curve25519_dalek|ml_kem|ml_dsa|slh_dsa|p256|p384|p521|k256|rsa|ecdsa|ed25519|ed448|minisign_verify|pqcrypto_\w+|oqs)::/gu,
            within: (path) => RUST_SOURCE.test(path),
            why: ([, crate]) => `the ${crate} crate is one half of a suite at most: pq-suite's hsig_root takes both, and its hkem and hsig in Blood`,
        },
        {
            reach: /\bawslc\.((?:ed25519|x25519|mlkem1024|mldsa87)_(?!\w*BYTES)[a-z]\w*)\s*\(/gu,
            within: (path) => BLOOD_SOURCE.test(path),
            why: ([, call]) => `awslc.${call} is one half of a suite at most: pq_suite's hkem, hsig and hsig_root take both`,
        },
        {
            // A class, not a constant: `MLKEMGenerator`, never `MLKEM_SEED_BYTES`.
            reach: /\b(X25519Agreement|X448Agreement|ECDHC?BasicAgreement|Ed25519(?:ctx|ph)?Signer|Ed448(?:ph)?Signer|ECDSASigner|RSAEngine|(?:Hash)?(?:MLKEM|MLDSA|SLHDSA)[A-Z][a-z]\w*)\b/gu,
            within: (path) => KOTLIN_SOURCE.test(path),
            why: ([, name]) => `BouncyCastle's ${name} is one half of a suite at most: the phone's hkem/1 is passwords/Hkem.kt`,
        },
        {
            reach: /\b(KeyAgreement|KeyPairGenerator|Signature)\.getInstance\(|\bCipher\.getInstance\(\s*"RSA/gu,
            within: (path) => KOTLIN_SOURCE.test(path),
            why: (match) => `JCA's ${match[1] ?? `RSA Cipher`} is a classical primitive alone: the phone's hkem/1 is passwords/Hkem.kt`,
        },
    ],
    heading: `a public-key primitive outside the named suites: take hkem/1 to encrypt to a key and hsig/1 (hsig-root/1 for a root) to sign, from protocol/crypto in @intentic/sandbox-contract, pq-suite in Blood (hsig-root/1 in Rust too) or Hkem.kt on the phone, or say at the site what fixes the algorithm (rule 7) with \`// allow(crypto-primitives): <why>\``,
};

/** The door checks, by the manifest's ids (lib/file-rules.mjs). */
export const rules = [
    { id: "crypto-primitives", ...cryptoPrimitives },
    { id: "format-tiers", ...formatTiers },
    { id: "primitive-tiers", ...primitiveTiers },
    { id: "process-tiers", ...processTiers },
    { id: "tones", ...tones },
].map((rule) => ({ ...rule, idle: true }));
