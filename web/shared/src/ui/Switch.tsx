import type { ReactNode } from "react";
import styles from "./Switch.module.css";
import { cx } from "./cx";

interface SwitchProps {
    checked: boolean;
    onChange: (checked: boolean) => void;
    className?: string;
    /** The text of the switch, such as "Show Skip". */
    children: ReactNode;
}

/** An on and off button with a small track, such as "Show deactivated". */
export default function Switch({ checked, onChange, className, children }: SwitchProps) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() => onChange(!checked)}
            className={cx(styles.switch, className)}
        >
            <span aria-hidden="true" className={styles.track}>
                <span className={styles.knob} />
            </span>
            {children}
        </button>
    );
}
