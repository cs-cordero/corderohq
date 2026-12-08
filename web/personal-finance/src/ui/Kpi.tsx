import { Children, type CSSProperties, type ReactNode } from "react";
import typeStyles from "../styles/type.module.css";
import styles from "./Kpi.module.css";
import { cx } from "./cx";
import Toggletip, { InfoMark } from "./Toggletip";

interface KpiRowProps {
    /** The name of the section for a screen reader, such as "Top line". */
    label: string;
    children: ReactNode;
}

/**
 * A row of KPIs with an ink rule above. In a narrow row, the KPIs wrap onto more rows. Four KPIs go to
 * 2 × 2. Three and five KPIs go to three columns, and then to two columns. The KPIs never go to one column.
 */
export function KpiRow({ label, children }: KpiRowProps) {
    const count = Children.count(children);
    return (
        <section aria-label={label} className={styles.frame}>
            <div className={styles.row} data-count={count} style={{ "--kpi-count": count } as CSSProperties}>
                {children}
            </div>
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
            <div className={cx(typeStyles.label, styles.label)}>
                {label}
                {tip && (
                    <Toggletip label={`About ${label}`} tip={tip} className={styles.tip}>
                        <InfoMark />
                    </Toggletip>
                )}
            </div>
            <div className={cx(typeStyles.num, styles.value, tone === "warn" && styles.warn)}>{value}</div>
        </div>
    );
}
