// Approval state is carried separately from feedback, which can itself contain words of consent.
export const planRevision = (feedback: string | undefined): string => {
    const said = feedback?.trim();
    return said !== undefined && said !== ""
        ? `The user rejected the plan. It is not approved for execution. Feedback:\n${said}`
        : "The user rejected the plan. It is not approved for execution.";
};

export const planApproval = (feedback: string | undefined): string => {
    const notes = feedback?.trim();
    return notes === undefined || notes === "" ? "The user approved the plan." : `The user approved the plan with these instructions:\n${notes}`;
};
