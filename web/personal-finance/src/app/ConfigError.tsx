import EmptyState from "../ui/EmptyState";
import { CLIENT_ID_LOOKUP } from "./clientIdLookup";
import styles from "./Standalone.module.css";

/** The screen when `config.json` does not load. The app cannot start without it. */
export default function ConfigError({ message }: { message: string }) {
    return (
        <main className={styles.page}>
            <EmptyState
                title="Couldn’t load the app config"
                text={
                    <>
                        <p>{message}</p>
                        <p>
                            On a new machine, <code>config.dev.json</code> is possibly missing or bad. It needs{" "}
                            <code>cognitoDomain</code>, <code>cognitoRegion</code>, <code>clientId</code>, and{" "}
                            <code>stage</code>. Get the current dev <code>clientId</code> from CloudFormation:
                        </p>
                        <pre className={styles.command}>{CLIENT_ID_LOOKUP}</pre>
                    </>
                }
            />
        </main>
    );
}
