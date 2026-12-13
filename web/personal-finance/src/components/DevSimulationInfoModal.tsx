import { useEffect, useId, useRef, useState } from "react";
import { IS_DEV } from "@corderohq/shared/dev";
import Button from "@corderohq/shared/ui/Button";
import styles from "./DevSimulationInfoModal.module.css";

const _LS_KEY = "personalFinance.devSimInfoShownAt";
const _REAPPEAR_AFTER_MS = 12 * 60 * 60 * 1000;

function shouldShow(): boolean {
    if (!IS_DEV) return false;
    try {
        const raw = window.localStorage.getItem(_LS_KEY);
        if (!raw) return true;
        const last = new Date(raw).getTime();
        if (Number.isNaN(last)) return true;
        return Date.now() - last >= _REAPPEAR_AFTER_MS;
    } catch {
        return false;
    }
}

function markShown(): void {
    try {
        window.localStorage.setItem(_LS_KEY, new Date().toISOString());
    } catch {
        // A browser with no storage shows the reminder again next time. That is acceptable in dev.
    }
}

/**
 * A reminder about the simulated date, in dev mode only. It shows at most once every 12 hours in one browser.
 * The app shell mounts it, so it shows only after the sign-in. It uses a modal `<dialog>`, as `LeaveDialog`
 * does, and Escape closes it.
 */
export default function DevSimulationInfoModal() {
    // The check runs once, at mount. The reminder does not show again while the app stays open.
    const [visible, setVisible] = useState<boolean>(() => shouldShow());
    const ref = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    useEffect(() => {
        const dialog = ref.current;
        if (!visible || !dialog || dialog.open) return;
        dialog.showModal();
        // The page under the reminder does not scroll while the reminder shows.
        const before = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.body.style.overflow = before;
        };
    }, [visible]);

    if (!visible) return null;

    const dismiss = () => {
        markShown();
        ref.current?.close();
        setVisible(false);
    };

    return (
        <dialog
            ref={ref}
            aria-labelledby={titleId}
            className={styles.dialog}
            onCancel={(e) => {
                e.preventDefault();
                dismiss();
            }}
        >
            <h2 id={titleId} className={styles.title}>
                Dev mode reminder
            </h2>
            <ol className={styles.list}>
                <li>
                    Dev mode can simulate a <strong>future date</strong> with the date input in the top banner. Use it
                    to test the month rollover, the lock, and the pin behavior.
                </li>
                <li>
                    A simulation has <strong>real side effects</strong>. A budget page or the summary page under a
                    future date runs densify, which writes <em>real</em> Budget rows for each month from today to the
                    simulated date. Those rows stay after the simulation clears.
                </li>
                <li>
                    To remove them after a simulation, run{" "}
                    <code>uv run python lambda/scripts/wipe_future_budget_rows.py --stage dev</code>. It deletes the
                    Budget rows of the months after the real current month.
                </li>
            </ol>
            <div className={styles.buttons}>
                <Button variant="primary" onClick={dismiss}>
                    Got it
                </Button>
            </div>
            <p className={styles.footnote}>This reminder shows again at most once every 12 hours.</p>
        </dialog>
    );
}
