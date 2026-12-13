import { useState } from "react";
import { IS_DEV } from "@corderohq/shared/dev";
import { clearSimulatedDate, getSimulatedDate, setSimulatedDate } from "../simulated_date";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import TextInput from "@corderohq/shared/ui/TextInput";
import styles from "./DevBanner.module.css";

/** The thin strip above the shell in dev mode, with the control for a simulated date. */
export default function DevBanner() {
    const current = getSimulatedDate();
    const [draft, setDraft] = useState<string>(current ?? "");
    const [problem, setProblem] = useState<string | null>(null);

    if (!IS_DEV) return null;

    const simulating = current !== null;

    // Only today or a later date. A past date would let densify start at an earlier month and write $0
    // rows that stay after the simulation clears. The backend also refuses a past date.
    const todayIso = new Date().toISOString().slice(0, 10);

    const apply = () => {
        const trimmed = draft.trim();
        if (!trimmed) return;
        if (trimmed < todayIso) {
            setProblem(`The simulated date must be today (${todayIso}) or later.`);
            return;
        }
        setProblem(null);
        setSimulatedDate(trimmed);
    };

    return (
        <div className={cx(styles.banner, simulating && styles.simulating)}>
            <span className={styles.badge}>Dev mode</span>
            <div className={styles.sim}>
                <label htmlFor="dev-simulated-date">Simulate date</label>
                <TextInput
                    id="dev-simulated-date"
                    type="date"
                    size="row"
                    min={todayIso}
                    value={draft}
                    invalid={problem !== null}
                    className={styles.date}
                    onChange={(e) => {
                        setDraft(e.target.value);
                        setProblem(null);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") apply();
                    }}
                />
                <Button size="row" onClick={apply}>
                    Apply
                </Button>
                {simulating && (
                    <>
                        <span className={styles.active}>Simulating {current}</span>
                        <Button size="row" onClick={clearSimulatedDate}>
                            Clear
                        </Button>
                    </>
                )}
                {problem && (
                    <span role="alert" className={styles.problem}>
                        {problem}
                    </span>
                )}
            </div>
        </div>
    );
}
