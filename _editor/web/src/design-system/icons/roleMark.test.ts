import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { roleMark } from "@intentic/ui/role-mark";

const named = (label: string) => roleMark({ id: "agent-1", label });

it("keeps the two built-in symbols independent of the displayed language", () => {
    expect(roleMark({ id: FULL_ACCESS_ROLE, label: "Teacher" }).kind).toBe("all");
    expect(roleMark({ id: NO_ACCOUNTS_ROLE, label: "Nanny" }).kind).toBe("none");
});

// One title per job. Even with colour removed, a picker should distinguish every specialty.
const examples = {
    growth: "X growth",
    studio: "X studio",
    publish: "X publish",
    shorts: "YouTube Shorts",
    nanny: "Nanny",
    teacher: "Teacher",
    learning: "Librarian",
    assistant: "Executive assistant",
    planning: "Product manager",
    time: "Reminders",
    code: "Front-end developer",
    devops: "DevOps",
    operations: "Operations",
    automation: "Workflow automation",
    ai: "Machine learning engineer",
    database: "Database admin",
    data: "Data scientist",
    science: "Chemist",
    research: "Security researcher",
    debug: "Debugging",
    review: "Code reviewer",
    qa: "QA engineer",
    safety: "Security analyst",
    design: "UX designer",
    writing: "Copy editor",
    translation: "Translator",
    news: "Journalist",
    photo: "Photo editor",
    music: "Podcast producer",
    gaming: "Gaming",
    marketing: "Marketing lead",
    social: "Community manager",
    email: "Inbox assistant",
    support: "Customer care",
    sales: "Sales lead",
    hiring: "Recruiter",
    finance: "Financial planner",
    legal: "Legal counsel",
    travel: "Travel guide",
    logistics: "Delivery",
    shopping: "Shopping",
    food: "Meal planner",
    health: "Health",
    fitness: "Personal trainer",
    home: "Smart home",
    garden: "Gardener",
    pets: "Pet sitter",
};

it.each(Object.entries(examples))("selects %s for %s", (kind, label) => {
    expect(named(label).kind).toBe(kind);
});

it("uses a different silhouette for each job", () => {
    const paths = Object.values(examples).map((label) => named(label).path);
    expect(new Set(paths).size).toBe(paths.length);
});

it.each([
    [
        "nanny",
        [
            "Baby-sitter",
            "Childcare",
            "Nanny / Teacher",
            "Supervise the kids",
            "Children’s online safety",
            "Family monitor",
            "Screen-time helper",
            "Parental controls",
            "Au pair",
        ],
    ],
    ["nanny", ["Guide", "Przewodnik", "Begleiter", "Guía", "Niania", "Opiekunka dzieci", "Niñera", "Nounou", "Kinderbetreuung"]],
    ["teacher", ["Math tutor for kids", "Homework helper", "Homeschool teacher", "Nauczycielka", "Lehrerin", "Enseignant", "Profesora"]],
    ["studio", ["Video editor", "Film-maker", "Studio director"]],
    ["shorts", ["Shorts editor", "TikTok", "Instagram Reels"]],
    ["safety", ["Security monitor", "Privacy guardian"]],
    ["code", ["frontEnd", "Back End", "GITHUB DEVELOPER"]],
    ["design", ["UXDesigner", "UI/UX lead", "Senior design engineer"]],
    ["writing", ["Copy Writer", "Social media copywriter"]],
    ["translation", ["Tłumacz", "Traducteur", "Übersetzerin"]],
    ["other", ["Vega", "Cartographer", "Rocket", "Tea", "Contractor", "Cryptographer"]],
] as const)("recognises variants of %s", (kind, labels) => {
    for (const label of labels) {expect([label, named(label).kind]).toEqual([label, kind]);}
});

// "Advisor" says how someone works, not on what. The subject beside it does, and gets the icon.
it.each([
    ["finance", ["Financial advisor", "Tax consultant", "Billing"]],
    ["legal", ["Legal advisor", "Contracts"]],
    ["marketing", ["Marketing strategist", "SEO consultant"]],
    ["code", ["Software architect", "WordPress"]],
    ["devops", ["Cloud architect"]],
    ["planning", ["Consultant", "Architect", "Strategy", "Volunteer coordinator"]],
    ["learning", ["Study partner"]],
    ["sales", ["Partnerships", "Account manager", "Sprzedawca"]],
    ["growth", ["Leads", "Lead generation"]],
] as const)("reads %s from the subject, not the rank", (kind, labels) => {
    for (const label of labels) {expect([label, named(label).kind]).toEqual([label, kind]);}
});

// A short stem claims longer words that mean something else.
it.each([
    ["health", ["Physician", "Physiotherapist", "Nurse", "Psychologist", "Enfermera"]],
    ["science", ["Physicist"]],
    ["nanny", ["Nursery", "Preschool", "Governess", "Erzieherin", "Guide for Zosia"]],
    ["travel", ["Museum guide"]],
    ["support", ["Opiekun klienta", "Kundenbetreuer"]],
    ["food", ["Cocinero", "Cuisinier"]],
    ["pets", ["Dog trainer"]],
] as const)("gives %s its own words back", (kind, labels) => {
    for (const label of labels) {expect([label, named(label).kind]).toEqual([label, kind]);}
});

it("reads a missing title from the id and follows a rename without keeping the old job", () => {
    expect(roleMark({ id: "x-publish" }).kind).toBe("publish");
    expect(roleMark({ id: "x-publish", label: "Senior video editor" }).kind).toBe("studio");
    expect(roleMark({ id: "x-publish", label: "Vega" }).kind).toBe("other");
});

it("doesn't infer a job from a repository name until the role is renamed", () => {
    const id = "project-tools-studio";
    expect(roleMark({ id })).toEqual(roleMark({ id, label: "studio" }));
    expect(roleMark({ id }).kind).toBe("project");
    expect(roleMark({ id, label: "Teacher" }).kind).toBe("teacher");
});
