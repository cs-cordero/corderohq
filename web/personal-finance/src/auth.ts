import { getConfig } from "./config";

// The keys in sessionStorage. The tokens last only as long as the browser tab.
const _ACCESS_TOKEN = "access_token";
const _ID_TOKEN = "id_token";
const _REFRESH_TOKEN = "refresh_token";
const _EXPIRES_AT = "token_expires_at";
const _PKCE_VERIFIER = "pkce_code_verifier";

// The path of the sign-in page in the app.
export const SIGN_IN_PATH = "/login";

function generateCodeVerifier(): string {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    return btoa(String.fromCharCode(...array))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

async function generateCodeChallenge(verifier: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(verifier);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

/**
 * Send the user to the Cognito hosted page. The app uses it only for the steps that the sign-in page does not
 * show: the first sign-in with a temporary password, the TOTP setup, and a password reset.
 */
export function redirectToHostedSignIn(): void {
    const verifier = generateCodeVerifier();
    sessionStorage.setItem(_PKCE_VERIFIER, verifier);

    void generateCodeChallenge(verifier).then((challenge) => {
        const params = new URLSearchParams({
            response_type: "code",
            client_id: getConfig().clientId,
            redirect_uri: getConfig().appUrl + getConfig().callbackPath,
            // "profile" puts `given_name` into the ID token. "aws.cognito.signin.user.admin" lets the access
            // token register a passkey. The app client must permit both scopes.
            scope: "openid email profile aws.cognito.signin.user.admin",
            code_challenge_method: "S256",
            code_challenge: challenge,
        });
        window.location.href = `${getConfig().cognitoDomain}/oauth2/authorize?${params}`;
    });
}

/**
 * Return a path in this app that is safe to go to after the sign-in. Any other value becomes "/", so that a
 * link cannot send the user to another site.
 */
export function safeNextPath(next: string | null): string {
    if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
    if (next === SIGN_IN_PATH || next.startsWith(`${SIGN_IN_PATH}?`)) return "/";
    return next;
}

/** Send the user to the sign-in page. After the sign-in, the app opens the current page again. */
export function redirectToSignIn(): void {
    const here = window.location.pathname + window.location.search;
    const params = new URLSearchParams({ next: safeNextPath(here) });
    window.location.assign(`${SIGN_IN_PATH}?${params}`);
}

export type CallbackResult = { kind: "success" } | { kind: "no-code" } | { kind: "error"; reason: string };

// Permit one callback at a time. In dev, React StrictMode mounts CallbackPage two times.
// Without this guard, the second call finds that the first call used the PKCE verifier
// already. It then sends the user to the sign-in page, and the OAuth loop never ends.
let _callbackPromise: Promise<CallbackResult> | null = null;

export function handleCallback(): Promise<CallbackResult> {
    if (_callbackPromise) return _callbackPromise;

    _callbackPromise = (async () => {
        const params = new URLSearchParams(window.location.search);

        const cognitoError = params.get("error");
        if (cognitoError) {
            const desc = params.get("error_description");
            return { kind: "error", reason: desc ? `${cognitoError}: ${desc}` : cognitoError };
        }

        const code = params.get("code");
        const verifier = sessionStorage.getItem(_PKCE_VERIFIER);

        if (!code || !verifier) return { kind: "no-code" };

        sessionStorage.removeItem(_PKCE_VERIFIER);

        const response = await fetch("/oauth2/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                client_id: getConfig().clientId,
                redirect_uri: getConfig().appUrl + getConfig().callbackPath,
                code,
                code_verifier: verifier,
            }),
        });

        if (!response.ok) {
            const body = await response.text().catch(() => "");
            return { kind: "error", reason: `Token exchange failed: ${response.status} ${body}`.trim() };
        }

        const tokens = (await response.json()) as {
            access_token: string;
            id_token: string;
            refresh_token?: string;
            expires_in: number;
        };
        storeTokens({
            accessToken: tokens.access_token,
            idToken: tokens.id_token,
            refreshToken: tokens.refresh_token,
            expiresIn: tokens.expires_in,
        });
        return { kind: "success" };
    })();

    return _callbackPromise;
}

interface Tokens {
    accessToken: string;
    idToken: string;
    /** A refresh does not return a new refresh token. The stored one then stays. */
    refreshToken?: string;
    /** The life of the access token, in seconds. */
    expiresIn: number;
}

function storeTokens(tokens: Tokens): void {
    sessionStorage.setItem(_ACCESS_TOKEN, tokens.accessToken);
    sessionStorage.setItem(_ID_TOKEN, tokens.idToken);
    if (tokens.refreshToken) {
        sessionStorage.setItem(_REFRESH_TOKEN, tokens.refreshToken);
    }
    const expiresAt = Date.now() + tokens.expiresIn * 1000;
    sessionStorage.setItem(_EXPIRES_AT, expiresAt.toString());
}

function clearTokens(): void {
    for (const key of [_ACCESS_TOKEN, _ID_TOKEN, _REFRESH_TOKEN, _EXPIRES_AT]) sessionStorage.removeItem(key);
}

/** An error that the Cognito API returned. `type` is the short name, such as "NotAuthorizedException". */
export class CognitoError extends Error {
    readonly type: string;

    constructor(type: string, message: string) {
        super(message);
        this.name = "CognitoError";
        this.type = type;
    }
}

interface AuthenticationResult {
    AccessToken: string;
    IdToken: string;
    RefreshToken?: string;
    ExpiresIn: number;
}

interface AuthResponse {
    AuthenticationResult?: AuthenticationResult;
    ChallengeName?: string;
    ChallengeParameters?: Record<string, string>;
    Session?: string;
}

// Call one operation of the Cognito user pool API. These operations need no AWS signature: the app client ID
// identifies the caller. A failure throws a CognitoError.
async function callCognito<T>(operation: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(`https://cognito-idp.${getConfig().cognitoRegion}.amazonaws.com/`, {
        method: "POST",
        headers: {
            "Content-Type": "application/x-amz-json-1.1",
            "X-Amz-Target": `AWSCognitoIdentityProviderService.${operation}`,
        },
        body: JSON.stringify(body),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
        const fields = isPlainObject(payload) ? payload : {};
        // The type can have a prefix, such as "com.amazonaws...#NotAuthorizedException".
        const rawType = typeof fields.__type === "string" ? fields.__type : "UnknownError";
        const message = typeof fields.message === "string" ? fields.message : `HTTP ${response.status}`;
        throw new CognitoError(rawType.split("#").pop() ?? rawType, message);
    }
    return payload as T;
}

function tokensOf(result: AuthenticationResult): Tokens {
    return {
        accessToken: result.AccessToken,
        idToken: result.IdToken,
        refreshToken: result.RefreshToken,
        expiresIn: result.ExpiresIn,
    };
}

/** The state between the password step and the code step. Cognito gives the session a short life. */
export interface CodeChallenge {
    session: string;
    /** The Cognito user name. With an email alias, it is not the email. */
    username: string;
}

/**
 * The result of a step. "done": the tokens are stored. "code": the user must type the TOTP code. "hosted": the
 * user must finish on the Cognito hosted page, because the sign-in page does not show that step.
 */
export type SignInStep = { kind: "done" } | { kind: "code"; challenge: CodeChallenge } | { kind: "hosted" };

// The Cognito errors that only the hosted page can resolve: a password reset, and an account that is not confirmed.
const _HOSTED_ERRORS = new Set(["PasswordResetRequiredException", "UserNotConfirmedException"]);

function stepOf(response: AuthResponse, username: string): SignInStep {
    if (response.AuthenticationResult) {
        storeTokens(tokensOf(response.AuthenticationResult));
        return { kind: "done" };
    }
    if (response.ChallengeName === "SOFTWARE_TOKEN_MFA" && response.Session) {
        const cognitoName = response.ChallengeParameters?.USER_ID_FOR_SRP || username;
        return { kind: "code", challenge: { session: response.Session, username: cognitoName } };
    }
    // NEW_PASSWORD_REQUIRED, MFA_SETUP, and each other challenge.
    return { kind: "hosted" };
}

/** Send the email and the password. A wrong password throws a CognitoError. */
export async function signInWithPassword(email: string, password: string): Promise<SignInStep> {
    try {
        const response = await callCognito<AuthResponse>("InitiateAuth", {
            AuthFlow: "USER_PASSWORD_AUTH",
            ClientId: getConfig().clientId,
            AuthParameters: { USERNAME: email, PASSWORD: password },
        });
        return stepOf(response, email);
    } catch (error) {
        if (error instanceof CognitoError && _HOSTED_ERRORS.has(error.type)) return { kind: "hosted" };
        throw error;
    }
}

/** Send the TOTP code. A wrong code or an expired session throws a CognitoError. */
export async function confirmSignInCode(challenge: CodeChallenge, code: string): Promise<SignInStep> {
    const response = await callCognito<AuthResponse>("RespondToAuthChallenge", {
        ChallengeName: "SOFTWARE_TOKEN_MFA",
        ClientId: getConfig().clientId,
        Session: challenge.session,
        ChallengeResponses: { USERNAME: challenge.username, SOFTWARE_TOKEN_MFA_CODE: code },
    });
    return stepOf(response, challenge.username);
}

// The two WebAuthn calls of the browser take the options as JSON. These methods are newer than the TypeScript
// DOM types of this project, so this type names them.
interface WebAuthnStatics {
    parseRequestOptionsFromJSON(options: unknown): PublicKeyCredentialRequestOptions;
    parseCreationOptionsFromJSON(options: unknown): PublicKeyCredentialCreationOptions;
}

function webAuthn(): WebAuthnStatics {
    if (typeof PublicKeyCredential === "undefined" || !("parseRequestOptionsFromJSON" in PublicKeyCredential)) {
        throw new CognitoError("PasskeyUnsupported", "This browser does not support passkeys.");
    }
    return PublicKeyCredential as unknown as WebAuthnStatics;
}

/** True if the user cancelled the browser prompt for a passkey. */
export function isPasskeyCancelled(error: unknown): boolean {
    return error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "AbortError");
}

/**
 * Sign in with a passkey. Cognito sends the options for the browser, the browser asks the user for the passkey,
 * and the page sends the signed answer back. A user without a passkey makes Cognito throw a CognitoError.
 */
export async function signInWithPasskey(email: string): Promise<SignInStep> {
    const start = await callCognito<AuthResponse>("InitiateAuth", {
        AuthFlow: "USER_AUTH",
        ClientId: getConfig().clientId,
        AuthParameters: { USERNAME: email, PREFERRED_CHALLENGE: "WEB_AUTHN" },
    });
    const optionsJson = start.ChallengeParameters?.CREDENTIAL_REQUEST_OPTIONS;
    if (start.ChallengeName !== "WEB_AUTHN" || !start.Session || !optionsJson) {
        throw new CognitoError("PasskeyUnavailable", "This account has no passkey.");
    }
    const username = start.ChallengeParameters?.USER_ID_FOR_SRP || email;
    const options = webAuthn().parseRequestOptionsFromJSON(JSON.parse(optionsJson));
    const credential = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null;
    if (!credential) throw new DOMException("No passkey was chosen.", "NotAllowedError");

    const response = await callCognito<AuthResponse>("RespondToAuthChallenge", {
        ChallengeName: "WEB_AUTHN",
        ClientId: getConfig().clientId,
        Session: start.Session,
        ChallengeResponses: { USERNAME: username, CREDENTIAL: JSON.stringify(credential.toJSON()) },
    });
    return stepOf(response, username);
}

/** Add a passkey to the signed-in user. The browser asks the user to create it. */
export async function registerPasskey(): Promise<void> {
    const accessToken = await getAccessToken();
    const start = await callCognito<{ CredentialCreationOptions: unknown }>("StartWebAuthnRegistration", {
        AccessToken: accessToken,
    });
    const options = webAuthn().parseCreationOptionsFromJSON(start.CredentialCreationOptions);
    const credential = (await navigator.credentials.create({ publicKey: options })) as PublicKeyCredential | null;
    if (!credential) throw new DOMException("No passkey was created.", "NotAllowedError");
    await callCognito("CompleteWebAuthnRegistration", {
        AccessToken: accessToken,
        Credential: credential.toJSON(),
    });
}

// Deduplicates concurrent refresh attempts — multiple parallel API calls that
// all find an expired token will share a single in-flight refresh request
// instead of racing against each other.
let _refreshPromise: Promise<boolean> | null = null;

// Get new tokens with the refresh token. This works for the tokens of the sign-in page and of the hosted page.
async function refreshAccessToken(): Promise<boolean> {
    if (_refreshPromise) return _refreshPromise;

    _refreshPromise = (async () => {
        const refreshToken = sessionStorage.getItem(_REFRESH_TOKEN);
        if (!refreshToken) return false;

        const response = await callCognito<AuthResponse>("InitiateAuth", {
            AuthFlow: "REFRESH_TOKEN_AUTH",
            ClientId: getConfig().clientId,
            AuthParameters: { REFRESH_TOKEN: refreshToken },
        });
        if (!response.AuthenticationResult) return false;
        storeTokens(tokensOf(response.AuthenticationResult));
        return true;
    })();

    try {
        return await _refreshPromise;
    } finally {
        _refreshPromise = null;
    }
}

export async function getAccessToken(): Promise<string> {
    const expiresAt = parseInt(sessionStorage.getItem(_EXPIRES_AT) ?? "0", 10);
    const token = sessionStorage.getItem(_ACCESS_TOKEN);

    if (token && Date.now() < expiresAt - 60_000) {
        return token;
    }

    try {
        const refreshed = await refreshAccessToken();
        if (refreshed) {
            return sessionStorage.getItem(_ACCESS_TOKEN)!;
        }
    } catch {
        // The refresh failed. The user signs in again.
    }

    // Clear the tokens that do not work. Without this, the sign-in page finds a session and comes back here.
    clearTokens();
    redirectToSignIn();
    return new Promise(() => {}); // never resolves — page navigates away
}

/**
 * True if the tab has a session: an access token that is still good, or a refresh token. The refresh token can
 * be expired. The first API call then finds that and sends the user to the sign-in page.
 */
export function hasSession(): boolean {
    const expiresAt = parseInt(sessionStorage.getItem(_EXPIRES_AT) ?? "0", 10);
    const goodAccess = !!sessionStorage.getItem(_ACCESS_TOKEN) && Date.now() < expiresAt;
    return goodAccess || !!sessionStorage.getItem(_REFRESH_TOKEN);
}

/**
 * Sign out. Revoke the refresh token, so that nobody can use it again, and clear the tokens. Then go through the
 * Cognito logout page. That page clears the session of the hosted page, if the user used it, and comes back to the
 * app, which shows the sign-in page.
 */
export async function signOut(): Promise<void> {
    const refreshToken = sessionStorage.getItem(_REFRESH_TOKEN);
    sessionStorage.clear();
    if (refreshToken) {
        try {
            await callCognito("RevokeToken", { Token: refreshToken, ClientId: getConfig().clientId });
        } catch {
            // The token expires on its own. The sign-out continues.
        }
    }
    const params = new URLSearchParams({
        client_id: getConfig().clientId,
        logout_uri: getConfig().appUrl + getConfig().logoutPath,
    });
    window.location.href = `${getConfig().cognitoDomain}/logout?${params}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64urlDecode(input: string): string {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
}

function decodeJwtPayload(token: string): unknown {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    try {
        return JSON.parse(base64urlDecode(parts[1]));
    } catch {
        return null;
    }
}

/**
 * Return the name of the signed-in user for display: the `given_name` claim of the ID token, else the
 * `email` claim, else the `cognito:username` claim. An admin sets `given_name` on the Cognito user. The
 * access token holds none of these claims, so this reads the ID token. Returns null if the user is not
 * signed in or the token holds none of the claims.
 */
export function getCurrentUserName(): string | null {
    const token = sessionStorage.getItem(_ID_TOKEN);
    if (!token) return null;
    const payload = decodeJwtPayload(token);
    if (!isPlainObject(payload)) return null;
    for (const claim of ["given_name", "email", "cognito:username"]) {
        const value = payload[claim];
        if (typeof value === "string" && value) return value;
    }
    return null;
}

/**
 * Return the user's Cognito group memberships, parsed from the access token's
 * `cognito:groups` claim. The claim can arrive as either a JSON-encoded list or
 * a comma-separated string depending on API Gateway settings; both shapes are
 * handled. Returns `[]` if not signed in or the claim is absent.
 */
export function getCurrentUserGroups(): string[] {
    const token = sessionStorage.getItem(_ACCESS_TOKEN);
    if (!token) return [];
    const payload = decodeJwtPayload(token);
    if (!isPlainObject(payload)) return [];
    const groups = payload["cognito:groups"];
    if (Array.isArray(groups)) {
        return groups.filter((g): g is string => typeof g === "string");
    }
    if (typeof groups === "string") {
        return groups
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    }
    return [];
}
