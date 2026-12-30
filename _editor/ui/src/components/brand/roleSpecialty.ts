import type { RoleLike } from "./roleFace.js";

// A plain entry matches the whole word or its plural. Only a trailing * allows a prefix.
// Two adjacent words can also spell one entry (baby-sitter, front end, fact checker).
const SPECIALTIES = {
    nanny: "nanny nannies babysit* sitter childcare daycare childmind* caregiver* caretaker* parenting parental* childwatch* kindergart* kinderbetreu* kinderschutz tagesmutter nounou nourrice ninera cuidador* niani* opiekun* opieka rodziciel* nursery nurseries preschool* governess* erzieher*",
    teacher:
        "teach* tutor* mentor* coach* educat* educador* homework homeschool* school lesson* instructor* professor* trainer* pedag* lehrer* nachhilfe* professeur* enseignant* maestr* profesor* docente* nauczyciel* korepet* wychowaw*",
    learning:
        "learn* student* study studies studying scholar* course* training onboard* explain* academ* knowledge wiki* doc docs document* manual* handbook* librar* reader reading quiz* archiv* faq bibliot* nauka",
    code: "code coder coding wordpress dev develop* programmer* programming software frontend backend fullstack build hacking implement* refactor* api sdk cli tech webdev fullstackdev typescript javascript python rust golang java react vue node ios android mobile repo git github migration* shell integration* programist* koder* deweloper* entwickler* developpeur* desarrollador*",
    devops: "devops infra* deploy* sysadmin server* cloud docker kubernetes k8s sre reliab* incident* oncall backup* recovery ci cd wdroz*",
    operations: "ops operations maintenance repair* mechanic* administrat* admin itops",
    automation: "automat* workflow* orchestrat* dispatch* router routing automatyzac*",
    ai: "llm ml chatbot* neural gpt prompting copilot",
    database: "sql database* postgres* mysql redis mongodb dba",
    data: "analy* data metric* stats statistic* dashboard* reporting bi analityk* datenanalys*",
    science: "science scientist* laboratory lab chemist* physic* biolog* experiment* naukow*",
    research:
        "research* investigat* inspect* explor* scout* detective* discover* insight* search* finder hunt* survey* factcheck* crawl* scrap* badacz* badani* recherche* forscher* investigad*",
    debug: "bug bugfix* debug* diagnos* triage* fixer troubleshooting",
    review: "review* critique* critic* feedback auditor* audit approv* recenz* prufer* revisor* relect*",
    qa: "qa test tester* testing quality verif* validat* checker* lint* e2e regression* kontroler*",
    safety: "secur* safe* guard* protect* defen* keeper* gatekeep* sentinel* sentry watchdog* watcher* privacy gdpr rodo risk* pentest* vuln* threat* moderat* trust monitor* alert* permission* auth authn authz authentication firewall* spam fraud* authoriz* cyber* bezpiecz* ochron* sicherheit* seguridad securite",
    design: "design* ux ui uxui visual* brand* art artist* artwork* illustrat* graphic* figma css style styling stylist typograph* font color* colour* creative* muse aesthetic* layout* theme* icon* logo* pixel* interface* usability accessib* a11y prototyp* wireframe* mockup* projektant* projektow* grafik* gestalter* disenad* graphiste*",
    writing:
        "writ* copy copywrit* author authorship authoring scribe* editor* proofread* blog* content article* newsletter* story stories storytell* narrat* speech* word* prose poet* poem* lyric* summar* note* changelog* pisarz* redaktor* korekt* autor* redact* ecrivain* escritor* texter*",
    translation: "translat* interpreter* linguist* localiz* localis* i18n l10n tlumacz* ubersetz* traduct* traduc*",
    news: "news journalist* reporter* press digest headlines wiadomosci",
    studio: "studio film* video* animat* motion cinemat* movie* youtube streaming streamer* montage",
    shorts: "shorts tiktok reel",
    photo: "photo* camera fotograf*",
    music: "music* audio sound* podcast* composer* musician* dj muzy* musik*",
    gaming: "game gamer* gaming esports dungeon*",
    publish: "publish* post posting poster dystrybuc* publik* publicacion* publieur*",
    growth: "growth grow* retention engagement audience follower* leads leadgen outreach",
    marketing: "marketing marketer* seo ad advert* campaign* launch* influencer* reklama",
    social: "social communit* twitter instagram linkedin reddit facebook discord",
    email: "email* mail* inbox messag* communicat* correspond* poczta",
    support: "support helpdesk customer* hotline service obslug* wsparc* klient* kunden* asistencia",
    sales: "sales sell* crm partnership* revenue business bizdev pitch* offer* sprzeda* vertrieb venta* vente*",
    hiring: "recruit* hiring hr talent* interview* candidate* rekrut* personalwesen",
    finance:
        "accountant* accounting bookkeep* ledger invoice* finance* financial budget* payroll invest* fundrais* banking tax* trading trader crypto stock* billing payment* insurance cfo ksiegow* finans* faktur* buchhalt* comptab* contab* contador*",
    legal: "legal lawyer* law attorney* contract complian* polic* prawni* adwokat* avocat* abogado* anwalt*",
    assistant: "secretar* concierge receptionist* sekretar*",
    planning:
        "plan planner* planning roadmap* product pm pmo direction* organiz* organis* schedul* calendar* agenda* booking* scrum agile sprint* backlog* decision* requirement* estimat* planist* planow* kalendar*",
    time: "alarm* reminder* timer* routine* habit* pomodoro przypomn*",
    travel: "travel* trip flight* holiday* vacation* hotel* navigat* tourism* podroz* reise* voyage* viaje*",
    logistics: "logistic* shipping shipment* delivery courier* inventory warehouse* transport*",
    shopping: "shop* purchase* buyer* grocery groceries coupon* ecommerce zakupy einkauf* compras",
    food: "chef cook* kitchen recipe* meal* nutrition* diet* food kuch* przepis* koch* cuisin* cocin*",
    health: "health* wellness medic* physician* physio* doctor* nurse* dentist* pharmac* psycholog* psychiatr* therap* mental* wellbeing zdrow* lekar* arzt medecin* medico* infirmier* enfermer* krankenschwester krankenpfleg* pielegniar*",
    fitness: "fitness exercise* workout* sport* gym running yoga trening*",
    home: "home household* housekeep* handyman cleaning smarthome",
    garden: "garden* plant* farm* nurtur* sustainab* ogrod*",
    pets: "pet dog cat puppy kitten veterinary vet",
};

export type RoleSpecialty = keyof typeof SPECIALTIES;

// A qualifier may be more informative than the final word, e.g. a video editor cuts film.
// Keep these as phrases so a subject alone doesn't outweigh a job like "security researcher".
const PHRASES = {
    nanny: ["au pair", "screen time", "nanny teacher", "parental control", "garde enfants", "garde d enfants", "opieka nad dziecmi"],
    teacher: ["teaching assistant", "homework helper", "home school", "study buddy", "study coach", "study assistant"],
    studio: ["video editor", "film editor", "video producer", "movie maker", "motion designer"],
    shorts: ["youtube shorts", "short form video", "shorts editor", "instagram reels"],
    photo: ["photo editor"],
    music: ["audio editor", "music producer", "sound designer"],
    gaming: ["game designer", "game developer"],
    review: ["code review", "code reviewer", "pr reviewer", "pull request review"],
    qa: ["quality assurance", "test automation", "automation tester", "qa automation"],
    data: ["data science", "data scientist", "data engineer", "business intelligence"],
    ai: ["machine learning", "artificial intelligence", "prompt engineer", "ai engineer"],
    database: ["database admin", "database administrator"],
    devops: ["site reliability", "release engineer"],
    safety: ["security analyst", "security auditor", "penetration tester"],
    research: ["user research", "ux research", "market research"],
    travel: ["travel planner", "trip planner", "travel guide", "tour guide", "city guide", "local guide", "museum guide"],
    food: ["meal planner", "meal planning", "meal prep"],
    health: ["health coach", "wellness coach"],
    fitness: ["personal trainer", "fitness coach", "running coach"],
    support: ["customer care", "customer success", "customer service", "customer support", "tech support", "help desk"],
    planning: ["project manager", "product manager", "project management"],
    hiring: ["human resources", "talent acquisition"],
    finance: ["financial analyst", "financial planner", "investment analyst"],
    sales: ["account manager", "account executive"],
    growth: ["lead generation"],
    social: ["social media"],
    pets: ["pet sitter", "dog sitter", "cat sitter", "pet care", "pet sitting", "dog trainer"],
    home: ["house sitter"],
} satisfies Partial<Record<RoleSpecialty, readonly string[]>>;

// Generic ranks and subject words only decide an otherwise ambiguous title.
const GENERIC = {
    code: "engineer* eng builder maker cto inzynier*",
    planning:
        "advis* consult* architect* strateg* coordinat* manager* management manage lead leader* head director* chief captain* boss supervisor* founder* ceo principal kierownik* lider* szef* menedzer*",
    nanny: "guide przewodnik begleiter guia",
    ai: "ai",
    assistant: "assistant* aide* helper* partner companion* asystent*",
    social: "media",
    support: "care",
} satisfies Partial<Record<RoleSpecialty, string>>;

const vocabulary = (table: Partial<Record<RoleSpecialty, string>>) => {
    const exact = new Map<string, RoleSpecialty>();
    const stems: [string, RoleSpecialty][] = [];
    // SAFETY: every table is keyed by RoleSpecialty.
    for (const [specialty, terms] of Object.entries(table) as [RoleSpecialty, string][]) {
        for (const term of terms.split(" ")) {
            if (term.endsWith("*")) {
                stems.push([term.slice(0, -1), specialty]);
            } else {
                exact.set(term, specialty);
            }
        }
    }
    return { exact, stems: stems.sort(([a], [b]) => b.length - a.length) };
};

const specialties = vocabulary(SPECIALTIES);
const generic = vocabulary(GENERIC);
const phrases = new Map<string, RoleSpecialty>();
for (const [kind, terms] of Object.entries(PHRASES)) {
    // SAFETY: PHRASES is checked against RoleSpecialty above.
    for (const term of terms) {phrases.set(term, kind as RoleSpecialty);}
}

type Vocabulary = ReturnType<typeof vocabulary>;

// A joined match must reach into the second word, so "security researcher" doesn't stop at "secur*".
const lookup = (word: string, known: Vocabulary, reaching = 0): RoleSpecialty | undefined =>
    known.exact.get(word) ??
    (word.length > 2 && word.endsWith("s") ? known.exact.get(word.slice(0, -1)) : undefined) ??
    known.stems.find(([stem]) => stem.length > reaching && word.startsWith(stem))?.[1];

const nameWords = (name: string): string[] =>
    name
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[łŁ]/g, "l")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);

// Prefer the job over the subject (a security researcher researches), and a phrase over its last
// word (a video editor makes films). A generic rank is only a fallback, even when it comes last.
const rightmost = (words: readonly string[], known: Vocabulary): RoleSpecialty | undefined => {
    for (let at = words.length - 1; at >= 0; at--) {
        const before = words[at - 1];
        if (known === specialties && before !== undefined) {
            const pair = `${before  } ${  words[at]}`;
            const phrase = (at > 1 ? phrases.get(`${words[at - 2]  } ${  pair}`) : undefined) ?? phrases.get(pair);
            if (phrase) {return phrase;}
        }
        const joined = before === undefined ? undefined : lookup(before + words[at]!, known, before.length);
        const found = joined ?? lookup(words[at]!, known);
        if (found !== undefined) {return found;}
    }
    return undefined;
};

// A role created by projectRoleId is labelled with the last path segment. A repo name like "studio"
// says nothing about the job. Once renamed, the role gets the same matching as any other title.
const namedAfterItsRepo = ({ id, label }: RoleLike): boolean => {
    if (!id.startsWith("project-")) {return false;}
    if (!label) {return true;}
    const segment = label.replace(/[^a-zA-Z0-9_-]+/g, "-").toLowerCase();
    const path = id.slice("project-".length).toLowerCase();
    return segment !== "" && (path === segment || path.endsWith(`-${segment}`));
};

export function roleSpecialty(role: RoleLike): RoleSpecialty | "project" | "other" {
    if (namedAfterItsRepo(role)) {return "project";}
    const words = nameWords(role.label?.trim() || role.id);
    const family = words.some((word) =>
        /^(?:kids?|child|children|family|teens?|toddlers?|parents?|parental|sons?|daughters?|baby|babies|nanny)$/.test(word),
    );
    // Monitoring by itself can be an operations job. A tutor for kids still teaches.
    if (family && words.some((word) => /^(?:monitor|supervis|guard|protect|watch|safety|care|minder)/.test(word))) {return "nanny";}
    return rightmost(words, specialties) ?? (family ? "nanny" : rightmost(words, generic)) ?? "other";
}
