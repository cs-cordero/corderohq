import type { ReactNode } from "react";
import styles from "./Kpi.module.css";
import { cx } from "./cx";
import Toggletip, { InfoMark } from "./Toggletip";

interface KpiRowProps {
    /** The name of the section for a screen reader, such as "Top line". */
    label: string;
    children: ReactNode;
}

/** A row of KPIs with an ink rule above. The columns wrap on a narrow screen. */
export function KpiRow({ label, children }: KpiRowProps) {
    return (
        <section aria-label={label} className={styles.row}>
            {children}
        </section>
    );
}

interface KpiProps {
    label: string;
    /** The figure, usually a `<Money>`. */
    value: ReactNode;
    tone?: "normal" | "warn";
    /** An optional help text. It shows as an "i" mark next to the label. */
    tip?: string;
}

/** One KPI: a label and a large figure. The figure becomes smaller in a narrow column. */
export default function Kpi({ label, value, tone = "normal", tip }: KpiProps) {
    return (
        <div className={styles.kpi}>
            <div className={styles.label}>
                {label}
                {tip && (
                    <Toggletip label={`About ${label}`} tip={tip} className={styles.tip}>
                        <InfoMark />
                    </Toggletip>
                )}
            </div>
            <div className={cx(styles.value, tone === "warn" && styles.warn)}>{value}</div>
        </div>
    );
}
