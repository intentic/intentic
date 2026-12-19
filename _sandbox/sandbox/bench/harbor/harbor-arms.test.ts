import { settingsOf, splitSettings } from "../intentic-box.js";
import { agentConfig, credentialsFor, DEFAULT_ARMS, FREEHAND, FREEHAND_COMMIT, HARBOR, harborCommand, intenticKwargs } from "./harbor-arms.js";

describe("the freehand arm's job", () => {
    it("imports FreeHand's adapter through the arm on the bench's model, with the suite's limit and the API reachable offline", () => {
        expect(agentConfig("freehand", 5400)).toEqual({
            import_path: "intentic_harbor.freehand:FreehandArm",
            model_name: "anthropic/claude-opus-5-5",
            override_timeout_sec: 5400,
            extra_allowed_hosts: ["api.anthropic.com"],
        });
    });

    it("keeps each task's own limit when the suite sets none", () => {
        expect(agentConfig("freehand", undefined)).not.toHaveProperty("override_timeout_sec");
    });

    it("installs FreeHand at the pinned commit beside the pinned Harbor", () => {
        expect(harborCommand("freehand")).toEqual(["-q", "--from", HARBOR, "--with", FREEHAND, "harbor"]);
        expect(FREEHAND).toBe(`freehand-ai @ https://github.com/microsoft/FreeHand/archive/${FREEHAND_COMMIT}.tar.gz`);
        expect(FREEHAND_COMMIT).toMatch(/^1ac2ba4[0-9a-f]{33}$/);
    });

    it("leaves the other arms' jobs as they were", () => {
        expect(agentConfig("intentic", 5400)).toEqual({ import_path: "intentic_harbor.agents:IntenticAgent", model_name: "anthropic/claude-opus-5-5", override_timeout_sec: 5400 });
        expect(agentConfig("claude-code", undefined)).toEqual({ name: "claude-code", model_name: "anthropic/claude-opus-5-5" });
        expect(harborCommand("intentic")).toEqual(["-q", "--from", HARBOR, "harbor"]);
    });

    it("runs only when named, since it bills an API key", () => {
        expect(DEFAULT_ARMS).toEqual(["claude-code", "claude-code-bridged", "intentic"]);
    });
});

describe("credentialsFor", () => {
    it("gives each arm the credential it signs with", () => {
        expect(credentialsFor(["intentic", "freehand"], { CLAUDE_CODE_OAUTH_TOKEN: "oauth", ANTHROPIC_API_KEY: "key" })).toEqual([
            ["intentic", "oauth"],
            ["freehand", "key"],
        ]);
    });

    it("refuses the freehand arm on a subscription token alone, saying why", () => {
        expect(() => credentialsFor(["intentic", "freehand"], { CLAUDE_CODE_OAUTH_TOKEN: "oauth" })).toThrow(
            /^ANTHROPIC_API_KEY is not set; the freehand arm needs an Anthropic API key: .*CLAUDE_CODE_OAUTH_TOKEN cannot stand in for it$/,
        );
    });

    it("names every arm a missing token holds up", () => {
        expect(() => credentialsFor(["claude-code", "intentic"], { ANTHROPIC_API_KEY: "key", CLAUDE_CODE_OAUTH_TOKEN: "" })).toThrow(
            /^CLAUDE_CODE_OAUTH_TOKEN is not set; the claude-code, intentic arms need a Claude subscription token/,
        );
    });
});

describe("the intentic arm's settings", () => {
    it("reads --settings pairs, booleans and numbers as such", () => {
        expect(settingsOf(["guidanceLean=false", "guidanceLeanHoldout=0.5", "systemPromptMode=claude"])).toEqual({ guidanceLean: false, guidanceLeanHoldout: 0.5, systemPromptMode: "claude" });
        expect(settingsOf([])).toBeUndefined();
        expect(() => settingsOf(["guidanceLean"])).toThrow(/key=value/);
    });

    it("holds every experiment at 0 unless a holdout is named, and keeps the rest as settings", () => {
        expect(splitSettings({})).toEqual({ env: "*=0", settings: {} });
        expect(splitSettings({ toolHotSetHoldout: 1, stableSystemPromptHoldout: 0.5, outputHoldout: 0.1, systemPromptMode: "claude" })).toEqual({
            env: "*=0,toolHotSet=1,stablePrompt=0.5,output=0.1",
            settings: { systemPromptMode: "claude" },
        });
    });

    it("leaves a holdout of no experiment to be refused as the unknown setting it is, and refuses a share out of range", () => {
        expect(splitSettings({ guidanceLeanHoldout: 0.5 }).settings).toEqual({ guidanceLeanHoldout: 0.5 });
        expect(() => splitSettings({ toolHotSetHoldout: 2 })).toThrow(/from 0 to 1/);
    });

    it("hands them to the box as one JSON object, which Harbor's --ak parses whole", () => {
        expect(intenticKwargs({ settings: { guidanceLean: true } })).toEqual(["--ak", 'settings={"guidanceLean":true}']);
    });

    it("passes only what is set", () => {
        expect(intenticKwargs({ image: "img", dev: undefined, captureCa: "/tmp/ca.pem" })).toEqual(["--ak", "image=img", "--ak", "capture_ca=/tmp/ca.pem"]);
        expect(intenticKwargs({})).toEqual([]);
    });
});
