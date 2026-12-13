import { useId } from "react";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import { BUDGET_TREATMENT_LABELS, BUDGET_TREATMENTS, type BudgetTreatment } from "../types";
import ChoiceTile from "@corderohq/shared/ui/ChoiceTile";
import { cx } from "@corderohq/shared/ui/cx";
import styles from "./TypeTiles.module.css";

interface TypeTilesProps {
    value: BudgetTreatment;
    onChange: (value: BudgetTreatment) => void;
    disabled?: boolean;
    className?: string;
}

/** The type of a transaction: Budget, Off-budget, or Skip, as three radio tiles. */
export default function TypeTiles({ value, onChange, disabled, className }: TypeTilesProps) {
    // Each form needs its own radio group name, so that two open forms do not share one group.
    const name = useId();
    return (
        <fieldset className={cx(styles.fieldset, className)}>
            <legend className={cx(typeStyles.label, styles.legend)}>Type</legend>
            <div className={styles.tiles}>
                {BUDGET_TREATMENTS.map((treatment) => (
                    <ChoiceTile
                        key={treatment}
                        type="radio"
                        name={name}
                        checked={value === treatment}
                        disabled={disabled}
                        onChange={() => onChange(treatment)}
                    >
                        {BUDGET_TREATMENT_LABELS[treatment]}
                    </ChoiceTile>
                ))}
            </div>
        </fieldset>
    );
}
