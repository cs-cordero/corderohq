import CarryMarker from "../../components/CarryMarker";
import DeductionRows from "../../components/DeductionRows";
import Money from "../../components/Money";
import ScopeChoice from "../../components/ScopeChoice";
import { formatMonthShort, formatYearMonth } from "../../format";
import table from "@corderohq/shared/styles/table.module.css";
import {
    DEDUCTION_KIND_LABELS,
    type IncomeMonthRecurring,
    PAY_FREQUENCIES,
    PAY_FREQUENCY_LABELS,
    PAYMENTS_PER_MONTH,
    type PayFrequency,
} from "../../types";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import Field from "@corderohq/shared/ui/Field";
import MoneyInput from "@corderohq/shared/ui/MoneyInput";
import MonthPicker from "../../ui/MonthPicker";
import Select from "@corderohq/shared/ui/Select";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import {
    endedBefore,
    fieldProblems,
    isChange,
    LABEL_MAX,
    type MoneyValues,
    netOf,
    type RecurringDraft,
    startEdit,
    undoKind,
} from "./income.logic";
import styles from "./Income.module.css";
import type { IncomeContext } from "./incomeUi";

const _MAX_EXPLANATION = 1000;

interface RecurringBlockProps {
    ctx: IncomeContext;
    /** The plannedIncomeId, or the `new:` key of a new income. */
    draftKey: string;
    /** The income of the month, or undefined for a new income. */
    income: IncomeMonthRecurring | undefined;
}

/** One recurring income: its breakdown, or its edit form while a draft is open. */
export default function RecurringBlock({ ctx, draftKey, income }: RecurringBlockProps) {
    const draft = ctx.drafts.get(draftKey);
    if (draft !== undefined && draft.kind !== "undo") {
        return <EditForm ctx={ctx} draftKey={draftKey} draft={draft} income={income} />;
    }
    if (income === undefined) return null;
    return <IncomeView ctx={ctx} income={income} draft={draft} />;
}

function frequencyText(frequency: PayFrequency): string {
    return `${PAY_FREQUENCY_LABELS[frequency]} · ${PAYMENTS_PER_MONTH[frequency]}× a month`;
}

/** The breakdown of one payment and of the month: Gross pay, each deduction, and Net pay. */
function Breakdown({ money, frequency, month }: { money: MoneyValues; frequency: PayFrequency; month: string }) {
    const times = PAYMENTS_PER_MONTH[frequency];
    return (
        <table className={cx(table.table, styles.breakdown)}>
            <thead>
                <tr>
                    <th scope="col" className={table.head}>
                        Line
                    </th>
                    <th scope="col" className={cx(table.head, table.num)}>
                        Per paycheck
                    </th>
                    <th scope="col" className={cx(table.head, table.num)}>
                        {formatMonthShort(month)}
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr className={table.row}>
                    <th scope="row">Gross pay</th>
                    <td className={table.num}>
                        <Money value={money.gross} />
                    </td>
                    <td className={table.num}>
                        <Money value={money.gross * times} />
                    </td>
                </tr>
                {money.deductions.map((d, i) => (
                    <tr key={i} className={table.row}>
                        <th scope="row">
                            <span className={styles.deduction}>
                                {d.label}
                                <Tag>{DEDUCTION_KIND_LABELS[d.kind]}</Tag>
                            </span>
                        </th>
                        <td className={table.num}>
                            <Money value={-d.amount} />
                        </td>
                        <td className={table.num}>
                            <Money value={-d.amount * times} />
                        </td>
                    </tr>
                ))}
                <tr className={table.total}>
                    <th scope="row">Net pay</th>
                    <td className={table.num}>
                        <Money value={netOf(money)} />
                    </td>
                    <td className={table.num}>
                        <Money value={netOf(money) * times} />
                    </td>
                </tr>
            </tbody>
        </table>
    );
}

/** An income with no open edit. An undo shows here as a pending change with its explanation. */
function IncomeView({
    ctx,
    income,
    draft,
}: {
    ctx: IncomeContext;
    income: IncomeMonthRecurring;
    draft: Extract<RecurringDraft, { kind: "undo" }> | undefined;
}) {
    const { month, future, currentMonth, editable, override, busy, setDraft, removeDraft } = ctx;
    const id = income.plannedIncomeId;
    const locked = endedBefore(income, currentMonth) && !override;
    const undo = undoKind(income, future);
    const marker = income.hasPinnedRecurringIncome ? "pin" : future && income.inherited === false ? "arrow" : null;
    const canAct = editable && !busy;

    return (
        <div className={cx(styles.income, draft && styles.pending)}>
            <div className={styles.incomeHeader}>
                <span className={styles.incomeLabel}>{income.label}</span>
                <span className={styles.frequency}>{frequencyText(income.frequency)}</span>
                {marker && <CarryMarker kind={marker} />}
                {income.endMonth !== undefined && (
                    <Tag>
                        {income.endMonth === month ? "Ends this month" : `Ends ${formatYearMonth(income.endMonth)}`}
                    </Tag>
                )}
                {draft && <Tag tone="accent">Unsaved</Tag>}
                <div className={styles.incomeActions}>
                    {draft ? (
                        <Button size="row" icon="revert" onClick={() => removeDraft(id)} disabled={busy}>
                            Revert
                        </Button>
                    ) : (
                        !locked && (
                            <>
                                {undo && (
                                    <Button
                                        size="row"
                                        icon="revert"
                                        disabled={!canAct}
                                        onClick={() =>
                                            setDraft(id, {
                                                kind: "undo",
                                                explanation: `Undo the change of ${income.label}`,
                                            })
                                        }
                                    >
                                        {undo === "pin" ? "Remove this-month value" : "Undo change"}
                                    </Button>
                                )}
                                <Button size="row" disabled={!canAct} onClick={() => setDraft(id, startEdit(income))}>
                                    Edit
                                </Button>
                            </>
                        )
                    )}
                </div>
            </div>
            {locked && income.carriedRecurringIncome?.endMonth && (
                <p className={styles.cardNote}>
                    This income ended in {formatYearMonth(income.carriedRecurringIncome.endMonth)}. Only an admin can
                    change it.
                </p>
            )}
            <Breakdown money={income} frequency={income.frequency} month={month} />
            {draft && (
                <div className={styles.editFooter}>
                    <p className={styles.cardNote}>
                        {income.hasPinnedRecurringIncome
                            ? "Removes the value for this month only. The month goes back to the carried value."
                            : "Removes the own value of this month. The month goes back to the value of earlier months."}
                    </p>
                    <Field label="Explanation" className={styles.why}>
                        <TextInput
                            size="row"
                            placeholder="Required"
                            maxLength={_MAX_EXPLANATION}
                            value={draft.explanation}
                            onChange={(e) => setDraft(id, { ...draft, explanation: e.target.value })}
                        />
                    </Field>
                </div>
            )}
        </div>
    );
}

/** The edit form of an income, or the form of a new income. */
function EditForm({
    ctx,
    draftKey,
    draft,
    income,
}: {
    ctx: IncomeContext;
    draftKey: string;
    draft: Extract<RecurringDraft, { kind: "edit" | "new" }>;
    income: IncomeMonthRecurring | undefined;
}) {
    const { month, currentMonth, setDraft, removeDraft, busy, editable } = ctx;
    const disabled = busy || !editable;
    const update = (change: Partial<typeof draft>) => setDraft(draftKey, { ...draft, ...change } as RecurringDraft);
    const problems = fieldProblems(draft);
    const net = netOf(draft);
    const times = PAYMENTS_PER_MONTH[draft.frequency];
    const changed = isChange(draft, income);
    // The end month cannot be before the current month, nor before the month on the screen.
    const floor = month > currentMonth ? month : currentMonth;

    return (
        <div className={cx(styles.income, styles.editing, changed && styles.pending)}>
            <div className={styles.incomeHeader}>
                {draft.kind === "new" ? (
                    <>
                        <span className={styles.incomeLabel}>New recurring income</span>
                        <span className={styles.frequency}>Starts in {formatYearMonth(month)} and carries forward</span>
                        <Tag tone="accent">New · unsaved</Tag>
                    </>
                ) : (
                    <>
                        <span className={styles.incomeLabel}>{income?.label}</span>
                        {changed && <Tag tone="accent">Unsaved</Tag>}
                    </>
                )}
                <div className={styles.incomeActions}>
                    <Button size="row" onClick={() => removeDraft(draftKey)} disabled={busy}>
                        {draft.kind === "new" ? "Remove" : "Cancel"}
                    </Button>
                </div>
            </div>

            <div className={styles.formFields}>
                <Field label="Label" className={styles.wide}>
                    <TextInput
                        size="row"
                        placeholder="e.g. Salary, Rent from unit B"
                        maxLength={LABEL_MAX}
                        value={draft.label}
                        disabled={disabled}
                        onChange={(e) => update({ label: e.target.value })}
                    />
                </Field>
                <Field label="Pay frequency">
                    <Select
                        size="row"
                        value={draft.frequency}
                        disabled={disabled}
                        onChange={(e) => update({ frequency: e.target.value as PayFrequency })}
                    >
                        {PAY_FREQUENCIES.map((f) => (
                            <option key={f} value={f}>
                                {frequencyText(f)}
                            </option>
                        ))}
                    </Select>
                </Field>
                <Field label="Gross per paycheck">
                    <MoneyInput
                        size="row"
                        value={draft.gross}
                        disabled={disabled}
                        onChange={(gross) => update({ gross: gross ?? 0 })}
                        className={styles.amount}
                    />
                </Field>
            </div>

            <DeductionRows
                deductions={draft.deductions}
                onChange={(deductions) => update({ deductions })}
                disabled={disabled}
            />

            <div className={styles.netLine}>
                <span>
                    Net per paycheck <Money value={net} />
                </span>
                <span>
                    {formatMonthShort(month)} <Money value={net * times} />
                </span>
            </div>
            {problems.length > 0 && (
                <ul className={styles.problems}>
                    {problems.map((p) => (
                        <li key={p}>{p}</li>
                    ))}
                </ul>
            )}

            <div className={styles.editFooter}>
                {draft.kind === "edit" && (
                    <ScopeChoice value={draft.scope} onChange={(scope) => update({ scope })} className={styles.scope} />
                )}
                <Field label="Explanation" className={styles.why}>
                    <TextInput
                        size="row"
                        placeholder="Required"
                        maxLength={_MAX_EXPLANATION}
                        value={draft.explanation}
                        disabled={disabled}
                        onChange={(e) => update({ explanation: e.target.value })}
                    />
                </Field>
                {draft.kind === "edit" && (
                    <Field label="Last month (optional)">
                        <MonthPicker
                            size="row"
                            value={
                                draft.scope === "FORWARD"
                                    ? draft.endMonth
                                    : (income?.carriedRecurringIncome?.endMonth ?? "")
                            }
                            onChange={(endMonth) => update({ endMonth })}
                            min={floor}
                            allowBlank
                            placeholder="No end"
                            align="right"
                            // A value for this month only keeps the end month of the carried value.
                            disabled={disabled || draft.scope === "THIS_MONTH"}
                        />
                    </Field>
                )}
            </div>
        </div>
    );
}
