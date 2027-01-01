/* A FAILURE'S WORDS WITH NOTHING OF THE PERSON'S LEFT IN THEM (2027-01-01), for a problem report (sandbox
 * problem-reports/). A failure nothing coded has only its message to tell it by, and a message can quote a path, a file
 * name, an address or a line of somebody's code. So the report carries the words on the list below, short numbers (an
 * exit code, an HTTP status) and system error names, each of which means the same on every computer, and a star where
 * anything else stood. The list is of words let through, never of words held back: a word nobody thought of is a star. */

const SAID = new Set(
    `a about accept accepted access account action active add address after again agent agents already an and another answer answered any api app
    are argument arguments array as asked at attempt auth authentication authorization available away back bad be because been before being below
    between body both branch broken browser bubblewrap buffer busy but by bwrap cache call called can cannot canceled cancelled changed check
    checkout child claude close closed code codex command commands commit config configuration connect connected connection container content
    context contract control conversation copy corrupt could create created credential credentials cursor daemon damaged data database day dead
    deadline decode delete deleted denied descriptor did died different directory disconnected disk do does done down dropped due during each empty
    encode end ended endpoint engine enough environment error errors event exceeded exec executable exist exists exit exited expected expired
    fail failed failure fatal fetch file files final find finish finished first folder for forbidden fork format found frame from full function
    gateway gemini generated get git gone got grok group had handle handshake has have header heap held helper history hook host http https image in
    incomplete index input inside install installed instance instead interrupted into invalid is isolation it its job json keep keeps kept key kill
    killed landing large last left length less level limit line link list load local lock locked long longer lost low main make maximum may memory
    merge message messages method mid minutes missing mode model models module more mount move moved must name namespace native needs network never
    new next no nobody node none not nothing null number object of off offline old on once one only open opened opencode operation option options or
    organization other out output over overlay overloaded own parameter parse part path payload peer pending permission permissions pi pipe place
    plan platform port position prepared process processes program promise prompt protocol provider proxy push queue quota range rate reach reached
    read reading ready rebase reconnect record refresh refused region rejected relay remote removed repository request requests required reset
    resolve resource response restart restarted result resume retry return returned root run runner running runtime sandbox schema seconds
    see send sent server service session sessions set settings setup shared shell shut side sign signal signed size skill slow so socket some spawn
    stale start started starting state status stderr stdin stdout step still stop stopped storage stream string subagent succeeded such support
    supported switched syntax system task temporarily temporary terminated than that the their them then there these they this thread through time
    timed timeout to token tokens too took tool tools transport tree trust tunnel turn type unable unauthorized unavailable undefined under unexpected
    unknown unreachable unsupported until up update updated upstream usage use used user using valid value verify version wait waited waiting was
    way web websocket went were what when where which while whole window with within without words work worker working workspace worktree write
    writing wrong yet you your zod`.split(/\s+/u),
);

// Node's and the kernel's own names for an error: ENOENT, EPIPE, ERR_MODULE_NOT_FOUND, SIGKILL.
const NAMED = /^(?:E[A-Z]{3,14}|ERR_[A-Z_]{3,60}|SIG[A-Z]{3,8})$/u;
// A JavaScript error's class: TypeError, AbortError.
const ERROR_CLASS = /^(?:[A-Z][a-z]{2,12}){1,2}Error$/u;
const SHORT_NUMBER = /^\d{1,3}$/u;
const MAX_LENGTH = 200;
const STARS = /\*(?:\s\*)+/gu;

const shown = (word: string): string => {
    if (SHORT_NUMBER.test(word) || NAMED.test(word) || ERROR_CLASS.test(word)) {
        return word;
    }
    // A contraction is its first word: `can't`, `doesn't`.
    const plain = word.toLowerCase();
    return SAID.has(plain) || SAID.has(plain.replace(/n't$/u, "")) || plain === "can't" ? plain : "*";
};

/**
 * A failure's message as a problem report may carry it: known words in their order, a star for each run of anything else.
 * A piece that is not one plain word (a path, an address, a file name, a flag) is a star whole, so nothing of it is
 * read word by word. Undefined when nothing known is left, which tells one failure from no other.
 */
export const failureWords = (message: string): string | undefined => {
    const words = message
        .split(/\s+/u)
        .map((piece) => piece.replaceAll(/^["'`([{<]+|["'`)\]}>.,:;!?]+$/gu, ""))
        .filter((piece) => piece !== "")
        .map(shown)
        .join(" ")
        .replaceAll(STARS, "*")
        .slice(0, MAX_LENGTH)
        .trim();
    return /[a-z0-9]/iu.test(words) ? words : undefined;
};
