import { createContext, type ReactNode, useContext, useId } from "react";
import typeStyles from "../styles/type.module.css";
import styles from "./Field.module.css";
import { cx } from "./cx";

interface FieldContextValue {
    id: string;
    problemId: string | undefined;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/**
 * The attributes that connect a control to its `Field`: the id of the label, and the problem line. A
 * control outside a `Field` uses its own `id` and must have an `aria-label`.
 */
export function useFieldControl(id: string | undefined, invalid: boolean | undefined) {
    const field = useContext(FieldContext);
    return {
        id: id ?? field?.id,
        "aria-describedby": field?.problemId,
        "aria-invalid": invalid || field?.problemId !== undefined || undefined,
    };
}

interface FieldProps {
    label: ReactNode;
    /** A text that tells the user what is wrong with the value. The control then has a warn border. */
    problem?: ReactNode;
    className?: string;
    /** One control: `TextInput`, `Select`, `MoneyInput`, or `MonthPicker`. */
    children: ReactNode;
}

/** A label, a control, and an optional problem line. */
export default function Field({ label, problem, className, children }: FieldProps) {
    const id = useId();
    const problemId = problem ? `${id}-problem` : undefined;
    return (
        <div className={cx(styles.field, className)}>
            <label htmlFor={id} className={typeStyles.label}>
                {label}
            </label>
            <FieldContext value={{ id, problemId }}>{children}</FieldContext>
            {problem && (
                <div id={problemId} className={styles.problem}>
                    {problem}
                </div>
            )}
        </div>
    );
}
