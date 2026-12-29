export type Stage = "dev" | "prod";

export const ROOT_DOMAIN = "corderohq.com";
export const WWW_DOMAIN = `www.${ROOT_DOMAIN}`;

export const HSA_DOMAIN = `hsa.${ROOT_DOMAIN}`;
export const AUTH_DOMAIN = `auth.${ROOT_DOMAIN}`;

export const PERSONAL_FINANCE_DOMAIN = `finance.${ROOT_DOMAIN}`;

// The one SES receipt rule set of the account. SES permits one active rule set in an account and
// region, so every stage of every app puts its rules here. A person activates it by hand.
export const INBOUND_RULE_SET_NAME = "corderohq-inbound";

// The ports of the local Vite dev servers. The dev Cognito client and the dev CORS rules accept them.
export const PERSONAL_FINANCE_LOCAL_ORIGIN = "http://localhost:5174";
export const HSA_LOCAL_ORIGIN = "http://localhost:5175";

// The sign-in routes of corderohq/auth_routes.py. Every API of the platform has them, with no JWT authorizer.
export const AUTH_ROUTE_PATHS = [
    "/api/auth/sign-in",
    "/api/auth/code",
    "/api/auth/passkey/start",
    "/api/auth/passkey/finish",
    "/api/auth/callback",
    "/api/auth/refresh",
    "/api/auth/sign-out",
] as const;

export function personalFinanceDomain(stage: Stage): string {
    return stage === "prod" ? PERSONAL_FINANCE_DOMAIN : `dev.${PERSONAL_FINANCE_DOMAIN}`;
}

export function personalFinanceOrigin(stage: Stage): string {
    return `https://${personalFinanceDomain(stage)}`;
}

export function hsaDomain(stage: Stage): string {
    return stage === "prod" ? HSA_DOMAIN : `dev.${HSA_DOMAIN}`;
}

export function hsaOrigin(stage: Stage): string {
    return `https://${hsaDomain(stage)}`;
}

// The URL of each app of the stage, for the app switcher in config.json. The keys are the app ids of
// web/shared/src/apps.ts.
export function appUrls(stage: Stage): Record<string, string> {
    return { "personal-finance": personalFinanceOrigin(stage), hsa: hsaOrigin(stage) };
}

// The mail domain of the receipt address. It has the same name as the site. An MX record and an
// A record can share a name.
export function hsaMailDomain(stage: Stage): string {
    return hsaDomain(stage);
}

// The files in lambda/ that no zip bundle uses. The render Lambda has its own container image, from
// renderer/. The CDK names each Lambda asset with a hash of the source folder, so a change to one of these
// files must not give the Lambdas new code.
export const LAMBDA_ASSET_EXCLUDE = [
    ".venv",
    ".pytest_cache",
    ".ruff_cache",
    "**/__pycache__",
    "**/.DS_Store",
    "tests",
    "scripts",
    "renderer",
    "debug_local.py",
    "uv.lock",
    ".python-version",
];
