import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import {
    CognitoError,
    confirmSignInCode,
    hasSession,
    isPasskeyCancelled,
    redirectToHostedSignIn,
    safeNextPath,
    signInWithPasskey,
    signInWithPassword,
    type CodeChallenge,
    type SignInStep,
} from "../auth";
import typeStyles from "../styles/type.module.css";
import { cx } from "../ui/cx";
import { useTheme } from "../theme";
import styles from "./SignInPage.module.css";

const _CODE_LENGTH = 6;
const _TOO_MANY = "Too many tries. Wait a few minutes, then try again.";
const _BAD_PASSWORD = "That email and password don’t match.";
const _NO_PASSKEY = "No passkey works for that email.";
const _CANCELLED = "The passkey sign-in was cancelled.";
const _WRONG_HOST = "Passkeys work only on corderohq.com. Use your password.";
const _NO_ACCESS = "This account has no access to this app. Ask an admin to add you.";

// The relying party ID of the user pool is corderohq.com. A browser accepts a passkey only on that domain or a
// subdomain of it. The local dev server runs on localhost, so there the page starts with the password step.
const _PASSKEY_HOST =
    window.location.hostname === "corderohq.com" || window.location.hostname.endsWith(".corderohq.com");
const _BAD_CODE = "That code didn’t work. Check your app and try again.";
const _TIMED_OUT = "The sign-in timed out. Sign in again.";
const _NO_SERVICE = "Couldn’t reach the sign-in service. Check the connection, then try again.";

// The key in localStorage for the email of the last good sign-in on this browser.
const _LAST_EMAIL_KEY = "corderohq.lastSignInEmail";

// Storage can be blocked, for example in a private window. Then the page asks for the email each time.
function readLastEmail(): string | null {
    try {
        return localStorage.getItem(_LAST_EMAIL_KEY) || null;
    } catch {
        return null;
    }
}

function writeLastEmail(email: string | null): void {
    try {
        if (email) localStorage.setItem(_LAST_EMAIL_KEY, email);
        else localStorage.removeItem(_LAST_EMAIL_KEY);
    } catch {
        // The page works without the stored email.
    }
}

type Step =
    { kind: "passkey" } | { kind: "password" } | { kind: "code"; challenge: CodeChallenge } | { kind: "hosted" };

// The text for an error of the password step.
function passwordError(error: unknown): string {
    if (!(error instanceof CognitoError)) return _NO_SERVICE;
    if (error.type === "NoAccess") return _NO_ACCESS;
    if (error.type === "TooManyRequestsException" || error.type === "LimitExceededException") return _TOO_MANY;
    if (error.type === "NotAuthorizedException") {
        return /attempts exceeded/i.test(error.message) ? _TOO_MANY : _BAD_PASSWORD;
    }
    return `Couldn’t sign in: ${error.message}`;
}

// The text for an error of the passkey step.
function passkeyError(error: unknown): string {
    if (isPasskeyCancelled(error)) return _CANCELLED;
    if (error instanceof DOMException && error.name === "SecurityError") return _WRONG_HOST;
    if (!(error instanceof CognitoError)) return _NO_SERVICE;
    if (error.type === "NoAccess") return _NO_ACCESS;
    if (error.type === "PasskeyUnsupported") return error.message;
    if (error.type === "PasskeyUnavailable" || error.type === "NotAuthorizedException") {
        return /attempts exceeded/i.test(error.message) ? _TOO_MANY : _NO_PASSKEY;
    }
    if (error.type === "TooManyRequestsException" || error.type === "LimitExceededException") return _TOO_MANY;
    return `Couldn’t sign in: ${error.message}`;
}

/**
 * The sign-in page. The default is the email and a passkey. After a good sign-in, the page keeps the email in
 * localStorage, so the next passkey sign-in needs only one click. A link in the footer switches to the email and the
 * password, then the code from the authenticator app. The steps that this page does not show go to the Cognito
 * hosted page: the first sign-in with a temporary password, the TOTP setup, and a password reset.
 *
 * `onSignedIn` runs after a good sign-in, before the app opens. An app uses it to read the new tokens, for
 * example its admin flag.
 */
export default function SignInPage({ onSignedIn }: { onSignedIn?: () => void }) {
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const next = safeNextPath(params.get("next"));
    const [theme, setTheme] = useTheme();

    const [step, setStep] = useState<Step>({ kind: _PASSKEY_HOST ? "passkey" : "password" });
    const [remembered, setRemembered] = useState(readLastEmail);
    const [email, setEmail] = useState(remembered ?? "");
    const [password, setPassword] = useState("");
    const [code, setCode] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    // The sign-in itself stores the tokens. This flag keeps the page from a redirect in the middle of it.
    const [startedHere, setStartedHere] = useState(false);

    if (!startedHere && hasSession()) return <Navigate to={next} replace />;

    // Go on from the result of a step.
    const follow = (result: SignInStep) => {
        if (result.kind === "done") {
            writeLastEmail(email.trim());
            onSignedIn?.();
            void navigate(next, { replace: true });
        } else if (result.kind === "code") {
            setCode("");
            setStep({ kind: "code", challenge: result.challenge });
        } else {
            setStep({ kind: "hosted" });
            redirectToHostedSignIn();
        }
    };

    const switchTo = (kind: "passkey" | "password") => {
        setPassword("");
        setCode("");
        setError("");
        setStep({ kind });
    };

    const forgetEmail = () => {
        writeLastEmail(null);
        setRemembered(null);
        setEmail("");
        setError("");
    };

    const submitPasskey = async (event: FormEvent) => {
        event.preventDefault();
        if (busy || !email.trim()) return;
        setBusy(true);
        setError("");
        setStartedHere(true);
        try {
            follow(await signInWithPasskey(email.trim()));
        } catch (err) {
            setError(passkeyError(err));
        } finally {
            setBusy(false);
        }
    };

    const submitPassword = async (event: FormEvent) => {
        event.preventDefault();
        if (busy || !email.trim() || !password) return;
        setBusy(true);
        setError("");
        setStartedHere(true);
        try {
            follow(await signInWithPassword(email.trim(), password));
        } catch (err) {
            setError(passwordError(err));
        } finally {
            setBusy(false);
        }
    };

    const submitCode = async (event: FormEvent) => {
        event.preventDefault();
        if (busy || step.kind !== "code" || code.length !== _CODE_LENGTH) return;
        setBusy(true);
        setError("");
        try {
            follow(await confirmSignInCode(step.challenge, code));
        } catch (err) {
            if (!(err instanceof CognitoError)) {
                setError(_NO_SERVICE);
            } else if (err.type === "NoAccess") {
                switchTo("password");
                setError(_NO_ACCESS);
            } else if (err.type === "CodeMismatchException" || err.type === "ExpiredCodeException") {
                setCode("");
                setError(_BAD_CODE);
            } else if (err.type === "TooManyRequestsException" || /attempts exceeded/i.test(err.message)) {
                setCode("");
                setError(_TOO_MANY);
            } else {
                // Usually the session of the sign-in expired. The user starts again with the password.
                switchTo("password");
                setError(_TIMED_OUT);
            }
        } finally {
            setBusy(false);
        }
    };

    const dark = theme === "dark";

    return (
        <div className={styles.page}>
            <main className={styles.main}>
                <div className={styles.column}>
                    <div className={styles.brandRow}>
                        <img src="/favicon.svg" alt="" className={styles.brandMark} />
                        <div className={styles.brand}>CorderoHQ</div>
                    </div>

                    {step.kind === "passkey" && (
                        <form className={styles.form} onSubmit={(e) => void submitPasskey(e)} noValidate>
                            <h1 className={styles.title}>Sign in</h1>
                            {error && (
                                <div role="alert" className={styles.alert}>
                                    {error}
                                </div>
                            )}
                            {remembered ? (
                                <p className={styles.text}>
                                    Sign in as <span className={styles.email}>{remembered}</span>.
                                </p>
                            ) : (
                                <label className={styles.field}>
                                    <span className={typeStyles.label}>Email</span>
                                    <input
                                        type="email"
                                        className={cx(styles.input, error && styles.inputError)}
                                        value={email}
                                        onChange={(e) => {
                                            setEmail(e.target.value);
                                            setError("");
                                        }}
                                        autoComplete="username"
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        aria-invalid={error ? true : undefined}
                                        autoFocus
                                    />
                                </label>
                            )}
                            <button
                                type="submit"
                                className={styles.submit}
                                disabled={busy || !email.trim()}
                                autoFocus={!!remembered}
                            >
                                {busy ? "Signing in…" : "Sign in with a passkey"}
                            </button>
                            {remembered && (
                                <button type="button" className={styles.textButton} onClick={forgetEmail}>
                                    Use a different account
                                </button>
                            )}
                        </form>
                    )}

                    {step.kind === "password" && (
                        <form className={styles.form} onSubmit={(e) => void submitPassword(e)} noValidate>
                            <h1 className={styles.title}>Sign in</h1>
                            {error && (
                                <div role="alert" className={styles.alert}>
                                    {error}
                                </div>
                            )}
                            <label className={styles.field}>
                                <span className={typeStyles.label}>Email</span>
                                <input
                                    type="email"
                                    className={styles.input}
                                    value={email}
                                    onChange={(e) => {
                                        setEmail(e.target.value);
                                        setError("");
                                    }}
                                    autoComplete="username"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    autoFocus
                                />
                            </label>
                            <label className={styles.field}>
                                <span className={typeStyles.label}>Password</span>
                                <input
                                    type="password"
                                    className={cx(styles.input, error && styles.inputError)}
                                    value={password}
                                    onChange={(e) => {
                                        setPassword(e.target.value);
                                        setError("");
                                    }}
                                    autoComplete="current-password"
                                    aria-invalid={error ? true : undefined}
                                />
                            </label>
                            <button
                                type="submit"
                                className={styles.submit}
                                disabled={busy || !email.trim() || !password}
                            >
                                {busy ? "Signing in…" : "Sign in"}
                            </button>
                        </form>
                    )}

                    {step.kind === "code" && (
                        <form className={styles.form} onSubmit={(e) => void submitCode(e)} noValidate>
                            <h1 className={styles.title}>Two-step verification</h1>
                            <p id="code-help" className={styles.text}>
                                Enter the 6-digit code from your authenticator app for{" "}
                                <span className={styles.email}>{email.trim()}</span>.
                            </p>
                            {error && (
                                <div role="alert" className={styles.alert}>
                                    {error}
                                </div>
                            )}
                            <label className={styles.field}>
                                <span className={typeStyles.label}>Authentication code</span>
                                <input
                                    className={cx(styles.input, styles.code, error && styles.inputError)}
                                    value={code}
                                    onChange={(e) => {
                                        setCode(e.target.value.replace(/\D/g, "").slice(0, _CODE_LENGTH));
                                        setError("");
                                    }}
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    maxLength={_CODE_LENGTH}
                                    placeholder="······"
                                    aria-describedby="code-help"
                                    aria-invalid={error ? true : undefined}
                                    autoFocus
                                />
                            </label>
                            <button
                                type="submit"
                                className={styles.submit}
                                disabled={busy || code.length !== _CODE_LENGTH}
                            >
                                {busy ? "Verifying…" : "Verify"}
                            </button>
                            <button type="button" className={styles.textButton} onClick={() => switchTo("password")}>
                                Back to sign in
                            </button>
                        </form>
                    )}

                    {step.kind === "hosted" && (
                        <div className={styles.form}>
                            <h1 className={styles.title}>One more step</h1>
                            <p className={styles.text}>
                                Your account needs a step that this page does not show. The Cognito sign-in page opens
                                now. Sign in there again to finish.
                            </p>
                        </div>
                    )}
                </div>
            </main>
            <footer className={styles.footer}>
                <button type="button" className={styles.themeButton} onClick={() => setTheme(dark ? "light" : "dark")}>
                    <span aria-hidden="true" className={styles.themeDot} />
                    {dark ? "Dark mode" : "Light mode"}
                </button>
                {step.kind === "passkey" && (
                    <button type="button" className={styles.altLink} onClick={() => switchTo("password")}>
                        Sign in with Password
                    </button>
                )}
                {step.kind === "password" && (
                    <button type="button" className={styles.altLink} onClick={() => switchTo("passkey")}>
                        Sign in with Passkey
                    </button>
                )}
            </footer>
        </div>
    );
}
