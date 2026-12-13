import { useId } from "react";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { ChangeScope } from "../types";
import ChoiceTile from "@corderohq/shared/ui/ChoiceTile";
import { cx } from "@corderohq/shared/ui/cx";
import styles from "./ScopeChoice.module.css";

/**
 * The choice for a change of a budget target or an income payment: this month only (the next month goes
 * back to the carried value), or from this month on (later months carry it forward).
 */
export default function ScopeChoice({
    value,
    onChange,
    className,
}: {
    value: ChangeScope;
    onChange: (scope: ChangeScope) => void;
    className?: string;
}) {
    // Each choice needs its own radio group name, so that two rows in edit do not share one group.
    const name = useId();
    return (
        <fieldset className={cx(styles.fieldset, className)}>
            <legend className={cx(typeStyles.label, styles.legend)}>Applies to</legend>
            <div className={styles.tiles}>
                <ChoiceTile
                    type="radio"
                    name={name}
                    icon="pin"
                    checked={value === "THIS_MONTH"}
                    onChange={() => onChange("THIS_MONTH")}
                >
                    This month only
                </ChoiceTile>
                <ChoiceTile
                    type="radio"
                    name={name}
                    icon="arrowFromBar"
                    checked={value === "FORWARD"}
                    onChange={() => onChange("FORWARD")}
                >
                    From this month on
                </ChoiceTile>
            </div>
        </fieldset>
    );
}
