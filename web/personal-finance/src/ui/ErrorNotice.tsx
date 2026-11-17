import Button from "./Button";
import { describeError } from "./describeError";
import styles from "./ErrorNotice.module.css";

interface ErrorNoticeProps {
    error: unknown;
    /** An optional "Try again" button, for example to load the data again. */
    onRetry?: () => void;
}

/** A block with a warn border and the text of an error. */
export default function ErrorNotice({ error, onRetry }: ErrorNoticeProps) {
    return (
        <div role="alert" className={styles.notice}>
            <div className={styles.text}>{describeError(error)}</div>
            {onRetry && (
                <Button size="row" onClick={onRetry}>
                    Try again
                </Button>
            )}
        </div>
    );
}
