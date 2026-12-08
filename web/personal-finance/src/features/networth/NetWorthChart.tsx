import { type PointerEvent, useState } from "react";
import { formatMoney, formatYearMonth } from "../../format";
import typeStyles from "../../styles/type.module.css";
import { cx } from "../../ui/cx";
import { abbrev, axisFor, type Range, xLabels } from "./networth.logic";
import styles from "./NetWorth.module.css";

interface NetWorthChartProps {
    /** The months of the range, oldest first. */
    months: readonly string[];
    /** The net worth of each month, in millionths of a dollar. */
    values: readonly number[];
    range: Range;
}

function whole(millionths: number): string {
    return formatMoney(millionths, { cents: false });
}

/**
 * The line of the net worth at the end of each month. The line is SVG. The grid labels, the month labels,
 * and the dots are HTML on top of it, so that the text keeps its size at each width. A pointer over the
 * plot, or a finger on it, picks the nearest month and shows its value in a popup.
 */
export default function NetWorthChart({ months, values, range }: NetWorthChartProps) {
    const [active, setActive] = useState<number | null>(null);
    const axis = axisFor(values);
    const y = (value: number) => ((axis.hi - value) / (axis.hi - axis.lo)) * 100;
    const x = (index: number) => (months.length > 1 ? (index / (months.length - 1)) * 100 : 50);
    const path = values.map((v, i) => `${i === 0 ? "M" : "L"}${(x(i) * 10).toFixed(1)} ${y(v).toFixed(2)}`).join(" ");
    const last = values.length - 1;
    const label =
        `Line chart of net worth from ${whole(values[0])} in ${formatYearMonth(months[0])} ` +
        `to ${whole(values[last])} in ${formatYearMonth(months[last])}`;
    const dotSize = months.length <= 12 ? 7 : months.length <= 36 ? 5 : 4;
    // A month beyond the range, from an old state, shows no popup.
    const shown = active !== null && active <= last ? active : null;

    const pick = (event: PointerEvent<HTMLDivElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        if (box.width === 0) return;
        const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
        setActive(months.length > 1 ? Math.round(share * (months.length - 1)) : 0);
    };

    return (
        <div role="img" aria-label={label} className={styles.chart}>
            <div
                className={styles.plot}
                onPointerMove={pick}
                onPointerDown={pick}
                onPointerLeave={() => setActive(null)}
            >
                {axis.ticks.map((tick) => (
                    <div key={tick} className={styles.gridLine} style={{ top: `${y(tick)}%` }}>
                        <span className={cx(typeStyles.num, styles.gridLabel)}>{abbrev(tick)}</span>
                    </div>
                ))}
                <div className={styles.baseLine} />
                <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true" className={styles.line}>
                    <path d={path} />
                </svg>
                {values.slice(0, last).map((v, i) => (
                    <div
                        key={months[i]}
                        className={cx(styles.dot, i === shown && styles.activeDot)}
                        style={{
                            left: `${x(i)}%`,
                            top: `${y(v)}%`,
                            // The active dot takes its larger size from the CSS.
                            ...(i === shown ? {} : { width: dotSize, height: dotSize }),
                        }}
                    />
                ))}
                <div
                    className={cx(styles.endDot, last === shown && styles.activeDot)}
                    style={{ left: `${x(last)}%`, top: `${y(values[last])}%` }}
                />
                {shown !== null && (
                    <div
                        className={cx(
                            styles.popup,
                            x(shown) < 15 && styles.popupStart,
                            x(shown) > 85 && styles.popupEnd,
                        )}
                        style={{ left: `${x(shown)}%`, top: `${y(values[shown])}%` }}
                    >
                        <span className={styles.popupMonth}>{formatYearMonth(months[shown])}</span>
                        <span className={cx(typeStyles.num, styles.popupValue)}>{whole(values[shown])}</span>
                    </div>
                )}
                {xLabels(months, range).map(({ index, label: text }) => (
                    <span key={index} className={cx(typeStyles.num, styles.xLabel)} style={{ left: `${x(index)}%` }}>
                        {text}
                    </span>
                ))}
            </div>
        </div>
    );
}
