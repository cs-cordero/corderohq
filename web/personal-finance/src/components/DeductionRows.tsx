import typeStyles from "@corderohq/shared/styles/type.module.css";
import { DEDUCTION_KIND_LABELS, DEDUCTION_KINDS, type Deduction, type DeductionKind } from "../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import IconButton from "@corderohq/shared/ui/IconButton";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import Select from "@corderohq/shared/ui/Select";
import TextInput from "@corderohq/shared/ui/TextInput";
import styles from "./DeductionRows.module.css";

const _NAME_MAX = 100;

interface DeductionRowsProps {
    deductions: readonly Deduction[];
    onChange: (deductions: Deduction[]) => void;
    disabled?: boolean;
}

/** The editable list of the deductions of one payment: the name, the kind, the amount, and Remove; then "Add deduction". */
export default function DeductionRows({ deductions, onChange, disabled }: DeductionRowsProps) {
    const setRow = (index: number, change: Partial<Deduction>) =>
        onChange(deductions.map((d, i) => (i === index ? { ...d, ...change } : d)));

    return (
        <div className={styles.rows}>
            <div className={typeStyles.label}>Deductions per paycheck</div>
            {deductions.length === 0 && <p className={styles.none}>No deductions. That’s fine for interest or rent.</p>}
            {deductions.map((d, index) => (
                <div key={index} className={styles.row}>
                    <TextInput
                        size="row"
                        aria-label="Deduction name"
                        placeholder="e.g. Federal income tax"
                        maxLength={_NAME_MAX}
                        value={d.label}
                        disabled={disabled}
                        onChange={(e) => setRow(index, { label: e.target.value })}
                        className={styles.name}
                    />
                    <Select
                        size="row"
                        aria-label="Deduction type"
                        value={d.kind}
                        disabled={disabled}
                        onChange={(e) => setRow(index, { kind: e.target.value as DeductionKind })}
                        className={styles.kind}
                    >
                        {DEDUCTION_KINDS.map((kind) => (
                            <option key={kind} value={kind}>
                                {DEDUCTION_KIND_LABELS[kind]}
                            </option>
                        ))}
                    </Select>
                    <MoneyInput
                        size="row"
                        aria-label="Deduction amount"
                        value={d.amount}
                        disabled={disabled}
                        onChange={(amount) => setRow(index, { amount: amount ?? 0 })}
                        className={styles.amount}
                    />
                    <IconButton
                        icon="close"
                        label="Remove deduction"
                        look="muted"
                        disabled={disabled}
                        onClick={() => onChange(deductions.filter((_, i) => i !== index))}
                    />
                </div>
            ))}
            <div>
                <Button
                    size="row"
                    variant="quiet"
                    icon="plus"
                    disabled={disabled}
                    onClick={() => onChange([...deductions, { label: "", kind: "TAX", amount: 0 }])}
                    className={cx(styles.add)}
                >
                    Add deduction
                </Button>
            </div>
        </div>
    );
}
