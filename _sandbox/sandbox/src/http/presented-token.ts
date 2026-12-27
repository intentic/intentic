/** The token a model request presents, in any of the places a model API reads one from: a bearer, Anthropic's header, Google's. */
export const presentedToken = (headers: Headers): string => {
    const authorization = headers.get("authorization") ?? "";
    return authorization.startsWith("Bearer ") ? authorization.slice(7) : (headers.get("x-api-key") ?? headers.get("x-goog-api-key") ?? "");
};
