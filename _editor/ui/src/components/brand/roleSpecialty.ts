import type { RoleLike } from "./roleFace.js";

export type RoleSpecialty = "code" | "design" | "research" | "writing" | "learning" | "planning" | "growth" | "safety";

// `word` matches that word, and the word plus a plural `s`; `stem*` matches any word it begins. English, plus the
// commonest Polish job titles, since the editor ships in Polish too. Accents are folded away before matching.
const SPECIALTIES = {
    code: [
        `code`, `coder`, `coding`, `dev`, `develop*`, `programmer*`, `programming`, `software`, `frontend`, `backend`,
        `fullstack`, `builder`, `build`, `maker`, `hacking`, `implement*`, `refactor*`, `api`, `sdk`, `cli`, `tech`,
        `typescript`, `javascript`, `python`, `rust`, `golang`, `java`, `react`, `vue`, `node`, `ios`, `android`,
        `mobile`, `repo`, `git`, `github`, `migration*`, `sql`, `database`, `devops`, `ops`, `infra*`, `deploy*`,
        `sysadmin`, `shell`, `server*`, `cloud`, `docker`, `kubernetes`, `k8s`, `ai`, `ml`, `llm`, `automat*`,
        `integration*`, `bugfix*`, `fixer`, `programist*`, `koder*`, `deweloper*`, `wdroz*`,
    ],
    design: [
        `design*`, `ux`, `ui`, `uxui`, `visual*`, `brand*`, `art`, `artist*`, `artwork*`, `illustrat*`, `graphic*`,
        `figma`, `css`, `style`, `styling`, `stylist`, `typograph*`, `font`, `color*`, `colour*`, `animat*`, `motion`,
        `creative*`, `muse`, `aesthetic*`, `layout*`, `theme*`, `icon*`, `logo*`, `pixel*`, `photo*`, `video*`,
        `interface*`, `usability`, `accessib*`, `a11y`, `prototyp*`, `wireframe*`, `mockup*`, `projektant*`,
        `projektow*`, `grafik*`,
    ],
    research: [
        `research*`, `analy*`, `investigat*`, `inspect*`, `explor*`, `scout*`, `detective*`, `discover*`, `insight*`,
        `search*`, `finder`, `hunt*`, `bug`, `debug*`, `diagnos*`, `triage*`, `data`, `metric*`, `stats`, `statistic*`,
        `science`, `scientist*`, `survey*`, `review*`, `factcheck*`, `crawl*`, `scrap*`, `badacz*`, `badani*`,
        `analityk*`,
    ],
    writing: [
        `writ*`, `copy`, `copywrit*`, `author`, `authoring`, `scribe*`, `editor*`, `editorial`, `proofread*`, `blog*`,
        `content`, `article*`, `newsletter*`, `story`, `stories`, `storytell*`, `narrat*`, `journalist*`, `reporter*`,
        `speech*`, `translat*`, `localiz*`, `localis*`, `i18n`, `l10n`, `word*`, `prose`, `poet*`, `poem*`, `lyric*`,
        `email*`, `mail`, `communicat*`, `messag*`, `summar*`, `note*`, `changelog*`, `support`, `helpdesk`,
        `customer*`, `pisarz*`, `redaktor*`, `tlumacz*`, `korekt*`,
    ],
    learning: [
        `learn*`, `teach*`, `tutor*`, `mentor*`, `coach*`, `educat*`, `student*`, `study`, `studies`, `studying`,
        `scholar*`, `school`, `course*`, `lesson*`, `trainer*`, `training`, `onboard*`, `explain*`, `professor*`,
        `academ*`, `knowledge`, `wiki*`, `doc`, `document*`, `manual*`, `handbook*`, `librar*`, `reader`, `reading`,
        `quiz*`, `archiv*`, `faq`, `accountant*`, `accounting`, `bookkeep*`, `ledger*`, `invoice*`, `finance*`,
        `financial`, `budget*`, `payroll`, `nauczyciel*`, `ksiegow*`, `finans*`, `faktur*`,
    ],
    planning: [
        `plan`, `planner*`, `planning`, `roadmap*`, `strateg*`, `architect*`, `product`, `pm`, `pmo`, `navigat*`,
        `direction*`, `organiz*`, `organis*`, `schedul*`, `calendar*`, `agenda*`, `coordinat*`, `orchestrat*`,
        `dispatch*`, `router`, `routing`, `scrum*`, `agile`, `sprint*`, `backlog*`, `travel*`, `trip`, `concierge*`,
        `secretar*`, `operations`, `logistic*`, `decision*`, `advis*`, `consult*`, `requirement*`, `estimat*`,
        `guide`, `planist*`, `planow*`, `sekretar*`,
    ],
    growth: [
        `growth`, `grow*`, `market*`, `seo`, `sales`, `sell*`, `social`, `communit*`, `outreach`, `ads`, `advert*`,
        `campaign*`, `launch*`, `garden*`, `nurtur*`, `plant*`, `farm*`, `sustainab*`, `retention`, `engagement`, `crm`,
        `leads`, `leadgen`, `partner*`, `fundrais*`, `invest*`, `revenue`, `business`, `bizdev`, `recruit*`, `hiring`,
        `hr`, `influenc*`, `audience`, `pitch*`, `health*`, `wellness`, `fitness`, `habit*`, `sprzeda*`, `ogrod*`,
        `rekrut*`,
    ],
    safety: [
        `secur*`, `safe*`, `guard*`, `protect*`, `defen*`, `keeper*`, `gatekeep*`, `sentinel*`, `sentry`, `watchdog*`,
        `watcher*`, `qa`, `test*`, `quality`, `verif*`, `validat*`, `checker*`, `audit*`, `complian*`, `legal`,
        `lawyer*`, `law`, `attorney*`, `privacy`, `gdpr`, `rodo`, `risk*`, `pentest*`, `vuln*`, `threat*`, `moderat*`,
        `trust`, `sre`, `reliab*`, `incident*`, `oncall`, `monitor*`, `alert*`, `backup*`, `recovery`, `polic*`,
        `lint*`, `approv*`, `permission*`, `auth`, `authn`, `authz`, `authentication`, `firewall*`, `spam`, `fraud*`,
        `e2e`, `authoriz*`, `bezpiecz*`, `ochron*`, `prawni*`,
    ],
} satisfies Record<RoleSpecialty, readonly string[]>;

// Titles that say someone is senior or responsible without saying at what.
const GENERIC = {
    code: [`engineer*`, `eng`, `cto`, `inzynier*`],
    planning: [
        `manager*`, `management`, `manage`, `lead`, `leader*`, `head`, `director*`, `chief`, `captain*`, `boss`,
        `supervisor*`, `founder*`, `ceo`, `principal`, `kierownik*`, `lider*`, `szef*`, `menedzer*`,
    ],
    design: [],
    research: [],
    writing: [],
    learning: [],
    growth: [],
    safety: [],
} satisfies Record<RoleSpecialty, readonly string[]>;

interface Vocabulary {
    readonly exact: ReadonlyMap<string, RoleSpecialty>;
    // Longest first, so `copywrit*` answers before a shorter stem that also fits.
    readonly stems: readonly (readonly [string, RoleSpecialty])[];
}

const vocabulary = (table: Record<RoleSpecialty, readonly string[]>): Vocabulary => {
    const exact = new Map<string, RoleSpecialty>();
    const stems: [string, RoleSpecialty][] = [];
    // SAFETY: `table` is keyed by exactly the specialties (both tables are checked with `satisfies`), so every key is one.
    for (const [specialty, words] of Object.entries(table) as [RoleSpecialty, readonly string[]][]) {
        for (const word of words) {
            if (word.endsWith(`*`)) {
                stems.push([word.slice(0, -1), specialty]);
            } else {
                exact.set(word, specialty);
            }
        }
    }
    return { exact, stems: stems.sort(([a], [b]) => b.length - a.length) };
};

const specialties = vocabulary(SPECIALTIES);
const generic = vocabulary(GENERIC);

// A stem only counts when it is longer than `reaching`. Two words read as one pass the first word's length, so the
// stem has to reach into the second (`copywrit*` for copy writer); one the first word matches alone would answer for
// both and skip the second, and a Security Researcher researches.
const lookup = (word: string, words: Vocabulary, reaching = 0): RoleSpecialty | undefined =>
    words.exact.get(word) ??
    (word.length > 2 && word.endsWith(`s`) ? words.exact.get(word.slice(0, -1)) : undefined) ??
    words.stems.find(([stem]) => stem.length > reaching && word.startsWith(stem))?.[1];

/** The name as lowercase words: accents folded, camelCase and every separator split, so `UI/UX`, `uxDesigner` and `ux-designer` all read alike. */
const nameWords = (name: string): string[] =>
    name
        .normalize(`NFKD`)
        .replace(/[\u0300-\u036f]/g, ``)
        .replace(/[łŁ]/g, (letter) => (letter === `ł` ? `l` : `L`))
        .replace(/([a-z0-9])([A-Z])/g, `$1 $2`)
        .replace(/([A-Z])([A-Z][a-z])/g, `$1 $2`)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word !== ``);

// The rightmost word the vocabulary knows. A word is tried joined with the one before it first, so `front end`,
// `on-call` and `copy writer` read as the one word they are.
const rightmost = (words: readonly string[], known: Vocabulary): RoleSpecialty | undefined => {
    for (let at = words.length - 1; at >= 0; at--) {
        const before = words[at - 1];
        const joined = before === undefined ? undefined : lookup(`${before}${words[at]}`, known, before.length);
        const found = joined ?? lookup(words[at]!, known);
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
};

// The one `projectRoleId` (web, models/sandbox/roles/projectRole.ts) writes: `project-` and the project's
// path, labelled with its last segment. Renaming the label ends the match, and the new name is read like any other.
const namedAfterItsRepo = ({ id, label }: RoleLike): boolean => {
    if (label === undefined || !id.startsWith(`project-`)) {
        return false;
    }
    const segment = label.replace(/[^a-zA-Z0-9_-]+/g, `-`).toLowerCase();
    const path = id.slice(`project-`.length).toLowerCase();
    return segment !== `` && (path === segment || path.endsWith(`-${segment}`));
};

/** Repository names and unrecognised titles get an abstract mark generated from the stable role id. */
export function roleSpecialty(role: RoleLike): RoleSpecialty | undefined {
    if (namedAfterItsRepo(role) || (role.label === undefined && role.id.startsWith(`project-`))) {
        return undefined;
    }
    const words = nameWords(role.label ?? role.id);
    return rightmost(words, specialties) ?? rightmost(words, generic);
}
