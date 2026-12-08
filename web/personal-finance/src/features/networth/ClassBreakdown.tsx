import { formatMoney, formatMonthShort } from "../../format";
import typeStyles from "../../styles/type.module.css";
import { ASSET_CLASS_LABELS } from "../../types";
import { cx } from "../../ui/cx";
import Toggletip, { InfoMark } from "../../ui/Toggletip";
import { type ClassShare, classColor, percentText, pieSlices, slicePath } from "./networth.logic";
import styles from "./NetWorth.module.css";

interface ClassBreakdownProps {
    month: string;
    classes: readonly ClassShare[];
    total: number;
    invested: number;
}

function whole(millionths: number): string {
    return formatMoney(millionths, { cents: false });
}

/** The assets of the newest month by class: a pie, then a list with a bar for each class. */
export default function ClassBreakdown({ month, classes, total, invested }: ClassBreakdownProps) {
    const label = (assetClass: string) => ASSET_CLASS_LABELS[assetClass] ?? assetClass;
    const slices = pieSlices(classes);
    const pieLabel =
        `Pie chart of assets by class, ${formatMonthShort(month)}: ` +
        classes.map((c) => `${label(c.assetClass)} ${percentText(c.share)}`).join(", ");

    return (
        <aside aria-label="Assets by class" className={styles.classes}>
            <div className={styles.panelHead}>
                <h2 className={cx(typeStyles.label, styles.panelTitle)}>Assets by class</h2>
                <span className={cx(typeStyles.num, styles.panelNote)}>{formatMonthShort(month)}</span>
            </div>
            {classes.length > 0 && (
                <svg viewBox="-1.02 -1.02 2.04 2.04" role="img" aria-label={pieLabel} className={styles.pie}>
                    {slices.map((s) =>
                        // One slice of the whole circle is a circle. An arc from a point to the same point draws nothing.
                        s.share >= 0.9999 ? (
                            <circle key={s.assetClass} r={1} style={{ fill: classColor(s.assetClass) }}>
                                <title>{`${label(s.assetClass)}: ${whole(s.value)} (${percentText(1)})`}</title>
                            </circle>
                        ) : (
                            <path
                                key={s.assetClass}
                                d={slicePath(s.start, s.end)}
                                style={{ fill: classColor(s.assetClass) }}
                            >
                                <title>{`${label(s.assetClass)}: ${whole(s.value)} (${percentText(s.share)})`}</title>
                            </path>
                        ),
                    )}
                </svg>
            )}
            <div className={styles.classList}>
                {classes.map((c) => (
                    <div key={c.assetClass} className={styles.classRow}>
                        <div className={styles.classLine}>
                            <span className={styles.className}>
                                <span
                                    aria-hidden="true"
                                    className={styles.swatch}
                                    style={{ background: classColor(c.assetClass) }}
                                />
                                {label(c.assetClass)}
                            </span>
                            <span className={styles.classFigures}>
                                <span className={typeStyles.num}>{whole(c.value)}</span>
                                <span className={cx(typeStyles.num, styles.percent)}>{percentText(c.share)}</span>
                            </span>
                        </div>
                        <div className={styles.bar}>
                            <div
                                className={styles.barFill}
                                style={{
                                    width: `${(c.share * 100).toFixed(2)}%`,
                                    background: classColor(c.assetClass),
                                }}
                            />
                        </div>
                    </div>
                ))}
                <div className={cx(styles.classLine, styles.classTotal)}>
                    <span>Total assets</span>
                    <span className={styles.classFigures}>
                        <span className={typeStyles.num}>{whole(total)}</span>
                        <span className={cx(typeStyles.num, styles.percent)}>{percentText(1)}</span>
                    </span>
                </div>
                <div className={cx(styles.classLine, styles.classInvested)}>
                    <span className={styles.className}>
                        Invested
                        <Toggletip label="About Invested" tip="Includes only non-real estate assets">
                            <InfoMark />
                        </Toggletip>
                    </span>
                    <span className={styles.classFigures}>
                        <span className={typeStyles.num}>{whole(invested)}</span>
                        <span className={cx(typeStyles.num, styles.percent)}>
                            {total > 0 ? percentText(invested / total) : "—"}
                        </span>
                    </span>
                </div>
            </div>
        </aside>
    );
}
