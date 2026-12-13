import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { handleCallback, SIGN_IN_PATH } from "../auth";
import EmptyState from "../ui/EmptyState";
import { CLIENT_ID_LOOKUP } from "./clientIdLookup";
import styles from "./Standalone.module.css";

/**
 * The page that the Cognito hosted page sends the user back to after the sign-in. A good code goes to the app.
 * With no code, the page goes to the sign-in page. A failed token exchange shows the error.
 *
 * `onSignedIn` runs after a good sign-in, before the app opens. An app uses it to read the new tokens, for
 * example its admin flag. Give a stable function, because the effect runs again when it changes.
 */
export default function CallbackPage({ onSignedIn }: { onSignedIn?: () => void }) {
    const navigate = useNavigate();
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        void handleCallback().then((result) => {
            if (result.kind === "success") {
                onSignedIn?.();
                void navigate("/", { replace: true });
            } else if (result.kind === "no-code") {
                void navigate(SIGN_IN_PATH, { replace: true });
            } else {
                setError(result.reason);
            }
        });
    }, [navigate, onSignedIn]);

    return (
        <main className={styles.page}>
            {error === null ? (
                <p className={styles.loading}>Signing in…</p>
            ) : (
                <EmptyState
                    title="Sign-in failed"
                    text={
                        <>
                            <p>{error}</p>
                            <p>
                                The usual cause is a <code>clientId</code> in <code>config.dev.json</code> that does not
                                match the deployed Cognito app client. Get the current value:
                            </p>
                            <pre className={styles.command}>{CLIENT_ID_LOOKUP}</pre>
                        </>
                    }
                />
            )}
        </main>
    );
}
