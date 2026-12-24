import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { REACH_CHECK as CHECK, type ReachCheck } from "@intentic/sandbox-contract/schemas/host-reach";
import { elevatedScriptCommand } from "../admin/elevated.js";
import { buildReachPlan } from "./reach-plan.js";
import { uacReachScript } from "./windows-fix-script.js";
import { prepareReachDirectory } from "./windows-password.js";

const risk = (id: string, fix: ReachCheck["fix"]): ReachCheck => ({ id, state: "risk", text: id, fix });
const base = { id: "plan", kind: "windows", folder: "/tmp/plan's folder", userSid: "S-1-5-21-1-2-3-1001" } as const;

test("bundles and deduplicates selected changes and explains each skipped check", () => {
    const checks: ReachCheck[] = [
        risk(CHECK.sleep, "user"),
        risk(CHECK.wakeLock, "admin"),
        risk(CHECK.autoSignIn, "password"),
        risk(CHECK.lidScreen, "driver"),
        risk(CHECK.lockScreenService, "service"),
        risk(CHECK.beforeSignIn, "op"),
        risk(CHECK.screenSaverLock, "manual"),
        { id: CHECK.lid, state: "ok", text: "OK" },
        { id: CHECK.idleLock, state: "unknown", text: "Unknown" },
    ];
    const requested = [...checks.map(({ id }) => id), CHECK.wakeLock, "future"];
    const plan = buildReachPlan({ ...base, requested, checks, driver: () => undefined });
    expect(plan.user).toEqual([CHECK.sleep]);
    expect(plan.admin).toEqual([CHECK.wakeLock, CHECK.autoSignIn]);
    expect(plan.answer.needsPassword).toBe(true);
    expect(plan.answer.skipped.map(({ id }) => id)).toEqual([
        CHECK.lidScreen,
        CHECK.lockScreenService,
        CHECK.beforeSignIn,
        CHECK.screenSaverLock,
        CHECK.lid,
        CHECK.idleLock,
        "future",
    ]);
    expect(plan.answer.skipped.every(({ why }) => why.length > 0)).toBe(true);
    const script = plan.answer.adminCommand!;
    expect(script).toContain("0e796bdb-100d-47d6-a2d5-f7d2daa51f51");
    expect(script).toContain("SecurityIdentifier('S-1-5-21-1-2-3-1001')");
    expect(script).toContain(`'${join(base.folder, "password.dpapi").replaceAll("'", "''")}'`);
    expect(script).not.toContain("/setdcvalueindex");
    const zipped = uacReachScript(script).match(/FromBase64String\('([^']+)'\)/u)?.[1];
    expect(gunzipSync(Buffer.from(zipped!, "base64")).toString()).toBe(script);
});

test("credential staging restricts access before writing ciphertext and consumes the file before any check", () => {
    const work = buildReachPlan({
        ...base,
        requested: [CHECK.autoSignIn, CHECK.lidScreen],
        checks: [risk(CHECK.lidScreen, "driver"), risk(CHECK.autoSignIn, "password")],
        driver: () => `'{"ok":true,"changed":true}'`,
    });
    const staging = prepareReachDirectory(work.resultPath, work.passwordPath, work.userSid);
    const script = work.answer.adminCommand!;
    expect(staging).toContain("[Console]::In.ReadToEnd()");
    expect(staging).toContain("$acl.SetAccessRuleProtection($true, $false)");
    expect(staging.indexOf("CreateDirectory($folder, $acl)")).toBeLessThan(staging.indexOf("WriteAllBytes("));
    expect(staging).toContain("::Protect($clear, $null, 'LocalMachine')");
    expect(script.indexOf("[IO.File]::Delete")).toBeLessThan(script.indexOf("$outcomes ="));
    expect(script.indexOf("if (status != 0) return Refusal(")).toBeLessThan(script.indexOf("return LsaStorePrivateData"));
    expect(script.indexOf("ValidateAndStore($name")).toBeLessThan(script.indexOf("-Name AutoAdminLogon"));
    expect(script).toContain("Windows rejected the password for the signed-in account");
    expect(script).toContain('case 0xC000015B: return "refused";');
    expect(script).toContain("turn off Passwordless account");
    expect(script).toContain("MicrosoftAccount");
    expect(script).toContain("Remove-ItemProperty -LiteralPath $winlogon -Name DefaultPassword");
    expect(script).toContain('{"ok":true,"changed":true}');
});

test("a missing Windows session and a user-only Linux request require no administrator command", () => {
    const checks = [risk(CHECK.autoSignIn, "password"), risk(CHECK.wakeLock, "user")];
    const windows = buildReachPlan({ ...base, requested: [CHECK.autoSignIn], checks, userSid: null });
    expect(windows.answer).toMatchObject({ needsPassword: false, skipped: [{ id: CHECK.autoSignIn }] });
    expect(windows.answer.adminCommand).toBeUndefined();
    const linux = buildReachPlan({ ...base, kind: "linux", requested: [CHECK.wakeLock], checks });
    expect(linux.user).toEqual([CHECK.wakeLock]);
    expect(linux.answer.adminCommand).toBeUndefined();
});

test("every Windows fix at once, the display driver included, fits one elevated command line", () => {
    const fixes = {
        [CHECK.wakeLock]: "admin",
        [CHECK.idleLock]: "admin",
        [CHECK.screenSaverLock]: "admin",
        [CHECK.dynamicLock]: "admin",
        [CHECK.helloOnly]: "admin",
        [CHECK.autoSignIn]: "password",
        [CHECK.lidScreen]: "driver",
        [CHECK.screenPointer]: "admin",
    } as const;
    const checks = Object.entries(fixes).map(([id, fix]) => risk(id, fix));
    const work = buildReachPlan({ ...base, requested: Object.keys(fixes), checks });
    expect(work.admin).toHaveLength(checks.length);
    const { command, args } = elevatedScriptCommand(uacReachScript(work.answer.adminCommand!), "win32");
    // CreateProcess refuses a command line of 32,767 characters or more.
    expect([command, ...args].join(" ").length + 2 * args.length).toBeLessThan(32_767);
});
