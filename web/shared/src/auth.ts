import { getConfig } from "./config";

// The PKCE verifier of the hosted page waits in sessionStorage, because the hosted page leaves the app and comes
// back. The tokens never go into storage.
const _PKCE_VERIFIER = "pkce_code_verifier";

// The path of the sign-in page in the app.
export const SIGN_IN_PATH = "/login";

// Refresh the access token one minute before it expires.
const _REFRESH_MARGIN_MS = 60_000;

/**
 * The tokens of the signed-in user, in memory only. The refresh token is in an HttpOnly cookie that only the API can
 * read. After a page load, `restoreSession` gets new tokens from `/api/auth/refresh`.
 */
interface Session {
    accessToken: string;
    idToken: string;
    /** The time in milliseconds when the access token expires. */
    expiresAt: number;
}

let _session: Session | null = null;

interface TokensBody {
    accessToken: string;
    idToken: string;
    /** The life of the access token, in seconds. */
    expiresIn: number;
}

function startSession(tokens: TokensBody): void {
    _session = {
        accessToken: tokens.accessToken,
        idToken: tokens.idToken,
        expiresAt: Date.now() + tokens.expiresIn * 1000,
    };
}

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

function callbackUrl(): string {
    return getConfig().appUrl + getConfig().callbackPath;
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
            redirect_uri: callbackUrl(),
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

/**
 * An error of a sign-in step. `type` is the short name of the Cognito error, such as "NotAuthorizedException", or a
 * name of the auth routes: "NoAccess", "NoSession", "PasskeyUnavailable", or "PasskeyUnsupported".
 */
export class CognitoError extends Error {
    readonly type: string;

    constructor(type: string, message: string) {
        super(message);
        this.name = "CognitoError";
        this.type = type;
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Call one of the sign-in routes of the API, `POST /api/auth/*`. A refusal throws a CognitoError. A network failure
 * throws the error of `fetch`.
 */
async function callAuth(route: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const response = await fetch(`/api/auth/${route}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    const fields = isPlainObject(payload) ? payload : {};
    if (!response.ok) {
        const type = typeof fields.type === "string" ? fields.type : "UnknownError";
        const message = typeof fields.message === "string" ? fields.message : `HTTP ${response.status}`;
        throw new CognitoError(type, message);
    }
    return fields;
}

function tokensOf(fields: Record<string, unknown>): TokensBody {
    const { accessToken, idToken, expiresIn } = fields;
    if (typeof accessToken !== "string" || typeof idToken !== "string" || typeof expiresIn !== "number") {
        throw new CognitoError("UnknownError", "The sign-in service returned no tokens.");
    }
    return { accessToken, idToken, expiresIn };
}

export type CallbackResult = { kind: "success" } | { kind: "no-code" } | { kind: "error"; reason: string };

// Permit one callback at a time. In dev, React StrictMode mounts CallbackPage two times.
// Without this guard, the second call finds that the first call used the PKCE verifier
// already. It then sends the user to the sign-in page, and the OAuth loop never ends.
let _callbackPromise: Promise<CallbackResult> | null = null;

/** Finish a sign-in on the hosted page: the API exchanges the code, and sets the cookie. */
export function handleCallback(): Promise<CallbackResult> {
    if (_callbackPromise) return _callbackPromise;

    _callbackPromise = (async (): Promise<CallbackResult> => {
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

        try {
            const body = { code, codeVerifier: verifier, redirectUri: callbackUrl() };
            startSession(tokensOf(await callAuth("callback", body)));
            return { kind: "success" };
        } catch (error) {
            if (error instanceof CognitoError && error.type === "NoAccess") {
                return { kind: "error", reason: "This account has no access to this app." };
            }
            return { kind: "error", reason: error instanceof Error ? error.message : String(error) };
        }
    })();

    return _callbackPromise;
}

/** The state between the password step and the code step. Cognito gives the session a short life. */
export interface CodeChallenge {
    session: string;
    /** The Cognito user name. With an email alias, it is not the email. */
    username: string;
}

/**
 * The result of a step. "done": the session started. "code": the user must type the TOTP code. "hosted": the user
 * must finish on the Cognito hosted page, because the sign-in page does not show that step.
 */
export type SignInStep = { kind: "done" } | { kind: "code"; challenge: CodeChallenge } | { kind: "hosted" };

function stepOf(fields: Record<string, unknown>): SignInStep {
    if (fields.step === "done") {
        startSession(tokensOf(fields));
        return { kind: "done" };
    }
    if (fields.step === "code" && typeof fields.session === "string" && typeof fields.username === "string") {
        return { kind: "code", challenge: { session: fields.session, username: fields.username } };
    }
    return { kind: "hosted" };
}

/** Send the email and the password. A wrong password throws a CognitoError. */
export async function signInWithPassword(email: string, password: string): Promise<SignInStep> {
    return stepOf(await callAuth("sign-in", { email, password }));
}

/** Send the TOTP code. A wrong code or an expired session throws a CognitoError. */
export async function confirmSignInCode(challenge: CodeChallenge, code: string): Promise<SignInStep> {
    return stepOf(await callAuth("code", { session: challenge.session, username: challenge.username, code }));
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
 * Sign in with a passkey. The API gets the options from Cognito, the browser asks the user for the passkey, and the
 * page sends the signed answer to the API. A user without a passkey gets a CognitoError.
 */
export async function signInWithPasskey(email: string): Promise<SignInStep> {
    const start = await callAuth("passkey/start", { email });
    if (typeof start.session !== "string" || typeof start.username !== "string") {
        throw new CognitoError("PasskeyUnavailable", "This account has no passkey.");
    }
    const options = webAuthn().parseRequestOptionsFromJSON(start.options);
    const credential = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null;
    if (!credential) throw new DOMException("No passkey was chosen.", "NotAllowedError");

    return stepOf(
        await callAuth("passkey/finish", {
            session: start.session,
            username: start.username,
            credential: credential.toJSON() as unknown,
        }),
    );
}

// Call one operation of the Cognito user pool API from the browser. Only the passkey registration does this,
// because it needs only the access token. A failure throws a CognitoError.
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

// Many API calls can find an expired token at the same time. They share one refresh request.
let _refreshPromise: Promise<boolean> | null = null;

/**
 * Get new tokens with the refresh token of the cookie. Return false when there is no session for this app: no
 * cookie, an expired one, or a user with no access to this app.
 */
async function refreshSession(): Promise<boolean> {
    if (_refreshPromise) return _refreshPromise;

    _refreshPromise = (async () => {
        try {
            startSession(tokensOf(await callAuth("refresh")));
            return true;
        } catch (error) {
            if (error instanceof CognitoError) {
                _session = null;
                return false;
            }
            throw error;
        }
    })();

    try {
        return await _refreshPromise;
    } finally {
        _refreshPromise = null;
    }
}

/**
 * Start the session of a page load from the cookie. Call it one time before the app renders, so that `hasSession`
 * knows the answer. A network failure counts as no session: the sign-in page then shows the error of its own call.
 */
export async function restoreSession(): Promise<void> {
    try {
        await refreshSession();
    } catch {
        _session = null;
    }
}

export async function getAccessToken(): Promise<string> {
    if (_session && Date.now() < _session.expiresAt - _REFRESH_MARGIN_MS) {
        return _session.accessToken;
    }

    try {
        if (await refreshSession()) return _session!.accessToken;
    } catch {
        // The refresh failed. The user signs in again.
    }

    _session = null;
    redirectToSignIn();
    return new Promise(() => {}); // never resolves — page navigates away
}

/**
 * True if the page has a session. The access token can be expired. The next API call then refreshes it, or sends
 * the user to the sign-in page.
 */
export function hasSession(): boolean {
    return _session !== null;
}

/**
 * Sign out. The API revokes the refresh token and clears the cookie, so the user is signed out on every site of the
 * stage. Then go through the Cognito logout page. That page clears the session of the hosted page, if the user used
 * it, and comes back to the app, which shows the sign-in page.
 */
export async function signOut(): Promise<void> {
    _session = null;
    try {
        await callAuth("sign-out");
    } catch {
        // The refresh token expires on its own. The sign-out continues.
    }
    const params = new URLSearchParams({
        client_id: getConfig().clientId,
        logout_uri: getConfig().appUrl + getConfig().logoutPath,
    });
    window.location.href = `${getConfig().cognitoDomain}/logout?${params}`;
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
    if (!_session) return null;
    const payload = decodeJwtPayload(_session.idToken);
    if (!isPlainObject(payload)) return null;
    for (const claim of ["given_name", "email", "cognito:username"]) {
        const value = payload[claim];
        if (typeof value === "string" && value) return value;
    }
    return null;
}

/**
 * Return the Cognito groups of the user, from the `cognito:groups` claim of the access token. The claim is a list
 * in the token. Returns `[]` if the user is not signed in or the claim is absent.
 */
export function getCurrentUserGroups(): string[] {
    if (!_session) return [];
    const payload = decodeJwtPayload(_session.accessToken);
    if (!isPlainObject(payload)) return [];
    const groups = payload["cognito:groups"];
    if (Array.isArray(groups)) {
        return groups.filter((g): g is string => typeof g === "string");
    }
    return [];
}
