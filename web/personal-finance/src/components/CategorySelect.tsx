import type { BudgetTreatment, Category } from "../types";
import Select, { type SelectProps } from "@corderohq/shared/ui/Select";

interface CategorySelectProps extends Omit<SelectProps, "value" | "onChange" | "children"> {
    /** The categoryId, or "" for none. */
    value: string;
    onChange: (categoryId: string) => void;
    /** All the categories, active and inactive. */
    categories: readonly Category[];
    /** The type of the transaction. It sets the text of the empty choice, and a Skip row has no category. */
    type: BudgetTreatment;
    /** The text of the empty choice for a Skip row. Import uses "No category". */
    skipLabel?: string;
}

const _EMPTY_LABEL: Record<BudgetTreatment, string> = {
    BUDGET_IMPACTING: "Choose…",
    OFF_BUDGET: "None (optional)",
    SKIP: "No category (Skip)",
};

/**
 * The category of a transaction. It lists the active categories by name, and also the current category
 * when that category is inactive, as "{name} (deactivated)". A Skip row has no category, so the select is
 * disabled for it.
 */
export default function CategorySelect({
    value,
    onChange,
    categories,
    type,
    skipLabel,
    disabled,
    ...rest
}: CategorySelectProps) {
    const options = categories
        .filter((c) => c.active || c.categoryId === value)
        .sort((a, b) => a.name.localeCompare(b.name));
    const skip = type === "SKIP";
    return (
        <Select
            {...rest}
            value={skip ? "" : value}
            disabled={disabled || skip}
            onChange={(e) => onChange(e.target.value)}
        >
            <option value="">{skip && skipLabel ? skipLabel : _EMPTY_LABEL[type]}</option>
            {options.map((c) => (
                <option key={c.categoryId} value={c.categoryId}>
                    {c.active ? c.name : `${c.name} (deactivated)`}
                </option>
            ))}
        </Select>
    );
}
