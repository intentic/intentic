import type { RoleSpecialty } from "./roleSpecialty.js";

// One flat ink per silhouette. All counters are transparent, including the space between overlapping
// figures. Each path is drawn on a 32-unit square and uses the even-odd fill rule.
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const colors = {
    honey: "#dc8b15",
    slate: "#71849e",
    jade: "#0da782",
    violet: "#9255e6",
    orange: "#ed6e2c",
    cherry: "#e83e61",
    blue: "#437fe9",
    lagoon: "#079cb6",
    leaf: "#63a135",
    pink: "#d04d9a",
    iris: "#7168ec",
};

const icon = (tone: keyof typeof colors, path: string) => ({ pigment: colors[tone], path });
export const ROLE_ICONS = {
    // The bottom right of the two built-ins is shared with the picker's lock.
    all: icon(
        "honey",
        `${circle(15.5, 9.5, 5.6) 
            }M6 26Q6 17 15.5 17T25 26Q25 27 24 27H7Q6 27 6 26Z M8.7 14.8A4.3 4.3 0 1 1 8 8Q7.4 11.6 8.7 14.8Z M22.3 14.8A4.3 4.3 0 1 0 23 8Q23.6 11.6 22.3 14.8Z M1 23Q1 16 9 17Q5 19 4 23ZM30 23Q30 16 22 17Q26 19 27 23Z`,
    ),
    none: icon(
        "slate",
        "M11 5A7.3 7.3 0 0 1 22 15Z M3 26Q3 19 12 18L22 27H4Q3 27 3 26Z M22 17Q27 18 28 22.5Z M3.6 4.5Q5 3 6.6 4.5L25 21.5Q26.5 23 25 24.5Q23.5 26 22 24.5L3.6 7.5Q2 6 3.6 4.5Z",
    ),
    growth: icon(
        "jade",
        `${circle(11.5, 9.5, 6.1) 
            }M1 26Q1 18 11.5 18T22 26Q22 27.5 20.5 27.5H2.5Q1 27.5 1 26Z M22 11V8a2 2 0 0 1 4 0v3h3a2 2 0 0 1 0 4h-3v3a2 2 0 0 1-4 0v-3h-3a2 2 0 0 1 0-4Z`,
    ),
    studio: icon(
        "violet",
        `${circle(7.7, 9, 5.1) +
            circle(7.7, 9, 1.8) +
            circle(19, 8.2, 5.8) +
            circle(19, 8.2, 2.1) 
            }M2 18Q2 16 4 16H20Q22 16 22 18V26Q22 28 20 28H4Q2 28 2 26Z M24 19 29 16Q30 15.5 30 17V27Q30 28.5 29 28L24 25Z`,
    ),
    publish: icon(
        "orange",
        "M2.6 13 28 3.5Q30.5 2.5 29.8 5L22 28Q21.6 29.5 20 28.6L13.5 23.5L9.4 27Q8.4 28 8.4 26.4V18L2.3 15.5Q.5 14.5 2.6 13Z M8.4 17.5 25 7 11.8 20 10.3 24V18.5Z",
    ),
    shorts: icon(
        "cherry",
        "M7 6Q7 3 10 3H22Q25 3 25 6V26Q25 29 22 29H10Q7 29 7 26Z M13 10V22L21 16Z M2 10a1.5 1.5 0 0 1 3 0v8a1.5 1.5 0 0 1-3 0Z M27 14a1.5 1.5 0 0 1 3 0v8a1.5 1.5 0 0 1-3 0Z",
    ),

    // The adult leans over the child. The little heart shares the space above their shoulders.
    nanny: icon(
        "pink",
        `${circle(10, 9, 5.6) +
            circle(22, 18, 4.1) 
            }M2 25Q2 16 10 16Q13 16 15.6 18Q15.8 21.3 18.1 22.6Q14 24 13.5 29H5Q2 29 2 25Z M16 29Q16 24 22 24T29 29Z M23 5.4C19 1 14.7 6.7 19 10L23 13L27 10C31.3 6.7 27 1 23 5.4Z`,
    ),
    teacher: icon(
        "iris",
        "M1.5 10 15 3.8Q16 3.4 17 3.8L30.5 10Q32 10.7 30.5 11.5L17 18Q16 18.5 15 18L4.5 13V20L6 25H1L2.5 20V12L1.5 11.5Q0 10.7 1.5 10Z M7 16.8 15 20.4Q16 20.9 17 20.4L25 16.8V23Q16 30 7 23Z",
    ),
    learning: icon("lagoon", "M2 6Q9 4 15 8V28Q9 24 2 25Z M17 8Q23 4 30 6V25Q23 24 17 28Z"),
    assistant: icon(
        "blue",
        "M3 23Q2 22 4 20Q7 17 7 13Q7 6 14 5V4a2 2 0 0 1 4 0v1q7 1 7 8Q25 17 28 20Q30 22 29 23Z M11 25H21A5 5 0 0 1 11 25Z M10 15H13Q13 10 17 10V8Q10 8 10 15Z",
    ),
    planning: icon(
        "orange",
        "M3 9Q3 6 6 6H8V4a2 2 0 0 1 4 0v2h8V4a2 2 0 0 1 4 0v2h2q3 0 3 3v17q0 3-3 3H6q-3 0-3-3Z M6 12H26V15H6Z M8 18H12V22H8Z M14 18H18V22H14Z M20 18H24V22H20Z",
    ),
    time: icon(
        "honey",
        `${circle(16, 17.5, 11.8)  }M14.4 10H17.6V16.6L22 19.2L20.4 22L14.4 18.4Z M2.3 12A6 6 0 0 1 11 3.8Z M21 3.8A6 6 0 0 1 29.7 12Z`,
    ),
    code: icon("blue", "M8 7 12 10.5 6.5 16 12 21.5 8 25 0 16Z M24 7 32 16 24 25 20 21.5 25.5 16 20 10.5Z M17 4H21L15 28H11Z"),
    devops: icon("lagoon", "M8 26A7 7 0 0 1 7 12A9.5 9.5 0 0 1 25.6 13A6.6 6.6 0 0 1 24 26Z M14 23H18V17H23L16 10 9 17H14Z"),
    operations: icon("slate", `M15 14A9 9 0 0 1 26 3L20 9 23 12 29 6A9 9 0 0 1 18 17L8 28A3.6 3.6 0 0 1 3 23Z${  circle(6, 25, 1.5)}`),
    automation: icon("honey", "M18 2H27L18 13H26Q27.5 13 26.5 14.5L10 30Q8.5 31 9 29L13 19H5Q4 19 5 17.5Z"),
    ai: icon(
        "iris",
        "M8 6V2H11V6H14.5V2H17.5V6H21V2H24V6Q26 6 26 8H30V11H26V14.5H30V17.5H26V21H30V24H26Q26 26 24 26V30H21V26H17.5V30H14.5V26H11V30H8V26Q6 26 6 24H2V21H6V17.5H2V14.5H6V11H2V8H6Q6 6 8 6Z M16 9Q17 15 23 16Q17 17 16 23Q15 17 9 16Q15 15 16 9Z",
    ),
    database: icon("violet", "M4 7a12 4.5 0 1 0 24 0a12 4.5 0 1 0-24 0Z M4 11Q16 17 28 11V16Q16 24 4 16Z M4 19Q16 26 28 19V25Q16 33 4 25Z"),
    data: icon("jade", "M3 18Q3 16 5 16H8Q10 16 10 18V28H3Z M12.5 11Q12.5 9 14.5 9H17.5Q19.5 9 19.5 11V28H12.5Z M22 5Q22 3 24 3H27Q29 3 29 5V28H22Z"),
    science: icon(
        "lagoon",
        `M10 3H22V6H20V12L29 25Q31 29 26 29H6Q1 29 3 25L12 12V6H10Z M15 6V13L11.5 18Q14 16.5 20.5 18L17 13V6Z${ 
            circle(13, 23, 1.8) 
            }${circle(20, 25, 1.2)}`,
    ),
    research: icon("blue", `M22.2 18.3 30 26Q31 27 29 29T26 30L18.3 22.2A11 11 0 1 1 22.2 18.3Z${  circle(13, 13, 6.6)}`),
    debug: icon(
        "cherry",
        "M8 11Q10 7 12 7L9 3 12 2 15 6H17L20 2 23 3 20 7Q22 7 24 11Z M8 13H24V15L29 12 30 15 25 18H30V21H25L30 25 28 27 23 23Q22 29 16 29T9 23L4 27 2 25 7 21H2V18H7L2 15 3 12 8 15Z M14.5 15H17.5V25H14.5Z",
    ),
    review: icon("iris", `M1 16Q7 5.5 16 5.5T31 16Q25 26.5 16 26.5T1 16Z${  circle(16, 16, 7.3)  }${circle(16, 16, 4.2)}`),
    qa: icon("jade", `${circle(16, 16, 13.4)  }M6.5 16 9.5 13 14 17.5 22.5 9 25.5 12 14 23.5Z`),
    safety: icon("blue", "M16 1.5 28 6V14Q28 24 16 30.5Q4 24 4 14V6Z M16 7 9 9.5V14Q9 20 16 25Z"),

    design: icon(
        "pink",
        `M16 3C-1 3-3 28 15 29Q21 29 18 23Q16 19 23 19C35 19 31 3 16 3Z${ 
            circle(8, 16, 2.1) 
            }${circle(12, 10, 2.1) 
            }${circle(19, 9, 2.1) 
            }${circle(24, 13.5, 2.1)}`,
    ),
    writing: icon("iris", "M3 28 7 12 20 5 27 12 20 25 4 29 13.5 19.5A3.5 3.5 0 1 0 12 18Z M21.5 3.5 24 1Q25 0 26 1L31 6Q32 7 31 8L28.5 10.5Z"),
    translation: icon(
        "blue",
        "M1 6H8V3H12V6H19V9H16Q15 14 12 17L15 20L13 23L9.5 19.5Q6 23 2 24L1 20Q5 19 7 17Q4 14 3 11H7Q8 13 9.5 14.5Q11 13 12 9H1Z M14 29 20 13H25L31 29H26.5L25.4 25.5H19.6L18.5 29Z M20.5 22.5H24.5L22.5 16.8Z",
    ),
    news: icon("slate", "M2 5H25V23Q25 25 27 25V10H30V24Q30 28 26 28H6Q2 28 2 24Z M6 9H21V12H6Z M6 15H12V23H6Z M15 15H21V18H15Z M15 20H21V23H15Z"),
    photo: icon(
        "slate",
        `M2 11Q2 8 5 8H9L12 4H20L23 8H27Q30 8 30 11V24Q30 27 27 27H5Q2 27 2 24Z${  circle(16, 17, 7.2)  }${circle(16, 17, 4.4)  }${circle(26, 12, 1.3)}`,
    ),
    music: icon("pink", "M9 8 28 3V22C28 28 17 29 17 23Q17 18 24 18V10L13 13V25C13 31 2 32 2 26Q2 21 9 21Z"),
    gaming: icon(
        "violet",
        `M10 6H22Q28 6 29 13L31 23Q31 30 24 26L20 22H12L8 26Q1 30 1 23L3 13Q4 6 10 6Z M8 10H11V13H14V16H11V19H8V16H5V13H8Z${ 
            circle(20, 16, 1.9) 
            }${circle(24, 12, 1.9)}`,
    ),
    marketing: icon("orange", "M2 12Q2 10 4 10H10V21H9L12 28H7L4 21Q2 21 2 19Z M12 10 25 4V27L12 21Z M27 11Q34 15.5 27 20Z"),
    social: icon(
        "violet",
        `M2 13Q2 4 13 4T24 13T13 22H10L3 26L4.5 19Q2 17 2 13Z M14 24Q26 23 26 13Q31 15 30 20Q30 23 28 25L29 29L23 27Q16 27 14 24Z${ 
            circle(8, 13, 1.5) 
            }${circle(13, 13, 1.5) 
            }${circle(18, 13, 1.5)}`,
    ),
    email: icon("blue", "M3 6H29L16 16Z M2 9 15 19Q16 20 17 19L30 9V24Q30 26 28 26H4Q2 26 2 24Z"),
    support: icon("lagoon", "M2 16a14 14 0 0 1 28 0v5q0 7-9 7h-2v1h-6v-5h6v1h2q5 0 5-4h-4V13H26A10.5 10.5 0 0 0 6 13H10V22H6Q2 22 2 18Z"),
    sales: icon("jade", `M3 5Q3 3 5 3H16L30 17 17 30 3 16Z${  circle(10, 10, 2.9)}`),
    hiring: icon(
        "honey",
        "M3 9H9V7Q9 3 13 3H19Q23 3 23 7V9H29Q30 9 30 11V16H2V11Q2 9 3 9Z M12.5 9H19.5V6.5H12.5Z M2 18H14V21H18V18H30V25Q30 28 27 28H5Q2 28 2 25Z",
    ),
    finance: icon(
        "jade",
        `M3 10Q3 7 6 6L23 3Q25 3 25 5V7L8 9H27Q29 9 29 11V14H23A5 5 0 0 0 23 24H29V26Q29 28 27 28H6Q3 28 3 25Z M23 16H31V22H23A3 3 0 0 1 23 16Z${ 
            circle(24, 19, 1.2)}`,
    ),
    legal: icon(
        "slate",
        "M14 3H18V6H29V9H18V25H24V29H8V25H14V9H3V6H14Z M1 19 6 10H8L13 19Q7 27 1 19Z M4.5 18H9.5L7 13Z M19 19 24 10H26L31 19Q25 27 19 19Z M22.5 18H27.5L25 13Z",
    ),

    travel: icon("lagoon", "M13 13 13.8 5Q14 2 16 1Q18 2 18.2 5L19 13 30 20V23L19 20 18 25 22 28V30L16 29 10 30V28L14 25 13 20 2 23V20Z"),
    logistics: icon(
        "blue",
        `M1 6H19V22H13A5 5 0 0 0 3 22H1Z M21 10H26L31 16V22H29A5 5 0 0 0 21 18Z M23 13V16H28L25.5 13Z${  circle(8, 24, 3.8)  }${circle(24, 24, 3.8)}`,
    ),
    shopping: icon("pink", `M1 4H7L8 8H31L27 19Q26.5 21 24 21H11Q8 21 7 18L4 8H1Z${  circle(12, 26, 3.4)  }${circle(24, 26, 3.4)}`),
    food: icon(
        "orange",
        "M6 22V19A6.8 6.8 0 0 1 9 6A8.3 8.3 0 0 1 23 6A6.8 6.8 0 0 1 26 19V22Z M6 24H26V29H6Z M11 20H14L13 14H10Z M18 20H21L22 14H19Z",
    ),
    health: icon("cherry", "M16 29 5 19C-6 7 8-2 16 7C24-2 38 7 27 19Z M14 10H18V14H22V18H18V22H14V18H10V14H14Z"),
    fitness: icon("iris", "M1 12H4V8H9V24H4V20H1Z M11 13H21V19H11Z M23 8H28V12H31V20H28V24H23Z"),
    home: icon("honey", "M1 15 15 3Q16 2 17 3L31 15H27V26Q27 29 24 29H19V19H13V29H8Q5 29 5 26V15Z"),
    garden: icon("leaf", "M14 29V22Q1 21 2 10Q13 10 16 18Q16 3 30 3Q30 17 18 19V29Z"),
    pets: icon(
        "orange",
        `${circle(5, 13, 3.5) +
            circle(12, 7, 3.8) +
            circle(21, 7, 3.8) +
            circle(27, 14, 3.4) 
            }M6 23Q11 14 16 14Q21 14 26 23Q28 31 20 28Q16 26 12 28Q4 31 6 23Z`,
    ),
    project: icon("honey", "M2 11V7Q2 4 5 4H13L16 7H26Q28 7 28 9V11Z M2 13H31L28 25Q27.5 28 25 28H5Q2 28 2 25Z"),
    other: icon(
        "slate",
        `${circle(12, 10, 6.1)  }M1 27Q1 18 12 18T23 27Q23 28 22 28H2Q1 28 1 27Z M25 4Q26 10 31 11Q26 12 25 18Q24 12 19 11Q24 10 25 4Z`,
    ),
} satisfies Record<RoleSpecialty | "all" | "none" | "project" | "other", ReturnType<typeof icon>>;

export const ROLE_COLORS = Object.values(colors);
