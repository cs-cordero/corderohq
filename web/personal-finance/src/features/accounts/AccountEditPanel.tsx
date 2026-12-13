import OwnerTiles from "../../components/OwnerTiles";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import {
    ACCOUNT_TYPE_LABELS,
    ACCOUNT_TYPE_META,
    ACCOUNT_TYPES,
    ASSET_CLASS_LABELS,
    ASSET_CLASSES,
    CASH_FLOW_ROLE_LABELS,
    CASH_FLOW_ROLES,
    DEFAULT_CASH_FLOW_ROLES,
    type Person,
    TARGET_YEAR_VINTAGES,
} from "../../types";
import Button from "@corderohq/shared/ui/Button";
import ChoiceTile from "@corderohq/shared/ui/ChoiceTile";
import { cx } from "@corderohq/shared/ui/cx";
import Field from "@corderohq/shared/ui/Field";
import MonthPicker from "../../ui/MonthPicker";
import Select from "@corderohq/shared/ui/Select";
import Switch from "@corderohq/shared/ui/Switch";
import TextInput from "@corderohq/shared/ui/TextInput";
import {
    type AccountDraft,
    type AccountForm,
    changeAccountType,
    chosenClasses,
    classText,
    toggleAssetClass,
} from "./accounts.logic";
import styles from "./Accounts.module.css";

interface AccountEditPanelProps {
    draft: AccountDraft;
    /** The first problem of the account, or null. */
    problem: string | null;
    people: readonly Person[];
    onChange: (form: AccountForm) => void;
    onToggleActive: () => void;
    /** Only for a new account: take it out of the draft. */
    onRemove: () => void;
    onDone: () => void;
}

/** The fields of one account, open in its row. Each change goes into the draft at once. */
export default function AccountEditPanel({
    draft,
    problem,
    people,
    onChange,
    onToggleActive,
    onRemove,
    onDone,
}: AccountEditPanelProps) {
    const form = draft.form;
    const isNew = draft.accountId === undefined;
    const meta = ACCOUNT_TYPE_META[form.accountType];
    const set = (change: Partial<AccountForm>) => onChange({ ...form, ...change });
    const defaultRole = DEFAULT_CASH_FLOW_ROLES[form.accountType];

    return (
        <div className={styles.panel}>
            <div className={styles.panelGrid}>
                <Field label="Name">
                    <TextInput
                        placeholder="Required"
                        maxLength={100}
                        value={form.name}
                        invalid={form.name.trim() === ""}
                        onChange={(e) => set({ name: e.target.value })}
                    />
                </Field>
                {isNew ? (
                    <Field label="Type">
                        <Select
                            value={form.accountType}
                            onChange={(e) => onChange(changeAccountType(form, e.target.value))}
                        >
                            {ACCOUNT_TYPES.map((t) => (
                                <option key={t} value={t}>
                                    {ACCOUNT_TYPE_LABELS[t]}
                                    {ACCOUNT_TYPE_META[t].liability ? " (liability)" : ""}
                                </option>
                            ))}
                        </Select>
                    </Field>
                ) : (
                    <div className={styles.fixedField}>
                        <span className={typeStyles.label}>Type</span>
                        <span className={styles.fixedValue}>
                            {ACCOUNT_TYPE_LABELS[form.accountType] ?? form.accountType}
                        </span>
                    </div>
                )}
                <Field label="Last four">
                    <TextInput
                        className={typeStyles.num}
                        inputMode="numeric"
                        placeholder="Optional, e.g. 1234, 9031"
                        value={form.accountNumberLastFour}
                        onChange={(e) => set({ accountNumberLastFour: e.target.value })}
                    />
                </Field>
                <Field label="Cash flow">
                    <Select value={form.cashFlowRole} onChange={(e) => set({ cashFlowRole: e.target.value })}>
                        <option value="">
                            {defaultRole ? `Default (${CASH_FLOW_ROLE_LABELS[defaultRole]})` : "Default"}
                        </option>
                        {CASH_FLOW_ROLES.map((r) => (
                            <option key={r} value={r}>
                                {CASH_FLOW_ROLE_LABELS[r]}
                            </option>
                        ))}
                    </Select>
                </Field>
            </div>

            <OwnerTiles people={people} owners={form.owners} onChange={(owners) => set({ owners })} />

            {chosenClasses(form.accountType) ? (
                <fieldset className={styles.fieldset}>
                    <legend className={cx(typeStyles.label, styles.legend)}>Asset classes</legend>
                    <div className={styles.tiles}>
                        {ASSET_CLASSES.map((c) => (
                            <ChoiceTile
                                key={c}
                                type="checkbox"
                                checked={form.assetClasses.includes(c)}
                                onChange={(checked) => onChange(toggleAssetClass(form, c, checked))}
                            >
                                {ASSET_CLASS_LABELS[c] ?? c}
                            </ChoiceTile>
                        ))}
                    </div>
                </fieldset>
            ) : (
                <div className={styles.fixedField}>
                    <span className={typeStyles.label}>Asset class</span>
                    <span className={styles.fixedValue}>{classText(form)}</span>
                </div>
            )}

            {form.assetClasses.includes("target_date") && (
                <Field label="Target year" className={styles.narrowField}>
                    <Select
                        value={form.targetYear === null ? "" : String(form.targetYear)}
                        invalid={form.targetYear === null}
                        onChange={(e) => set({ targetYear: e.target.value ? Number(e.target.value) : null })}
                    >
                        <option value="">Choose…</option>
                        {TARGET_YEAR_VINTAGES.map((y) => (
                            <option key={y} value={y}>
                                {y}
                            </option>
                        ))}
                    </Select>
                </Field>
            )}

            {meta?.amortizing && (
                <fieldset className={styles.fieldset}>
                    <legend className={cx(typeStyles.label, styles.legend)}>Loan terms (optional)</legend>
                    <div className={styles.loanFields}>
                        <Field label="Interest rate (%)">
                            <TextInput
                                className={cx(typeStyles.num, styles.loanInput)}
                                inputMode="decimal"
                                placeholder="6.125"
                                value={form.loanRatePct}
                                onChange={(e) => set({ loanRatePct: e.target.value })}
                            />
                        </Field>
                        <Field label="Monthly payment">
                            <TextInput
                                className={cx(typeStyles.num, styles.loanInput)}
                                inputMode="decimal"
                                placeholder="0.00"
                                value={form.loanPayment}
                                onChange={(e) => set({ loanPayment: e.target.value })}
                            />
                        </Field>
                        <Field label="Payoff month">
                            <MonthPicker
                                value={form.loanPayoff}
                                onChange={(loanPayoff) => set({ loanPayoff })}
                                allowBlank
                                placeholder="Choose…"
                            />
                        </Field>
                    </div>
                </fieldset>
            )}

            <Switch
                checked={form.excludedFromNetWorth}
                onChange={(excludedFromNetWorth) => set({ excludedFromNetWorth })}
            >
                Exclude from net worth
            </Switch>

            <Field label="Notes">
                <TextInput
                    placeholder="Optional"
                    maxLength={1000}
                    value={form.notes}
                    onChange={(e) => set({ notes: e.target.value })}
                />
            </Field>

            <div className={styles.panelFooter}>
                {isNew ? (
                    <Button onClick={onRemove}>Remove</Button>
                ) : draft.active ? (
                    <Button variant="warn" onClick={onToggleActive}>
                        Deactivate
                    </Button>
                ) : (
                    <Button onClick={onToggleActive}>Reactivate</Button>
                )}
                {problem && <span className={styles.problem}>{problem}</span>}
                <Button
                    variant="strong"
                    size="form"
                    className={styles.done}
                    disabled={problem !== null}
                    onClick={onDone}
                >
                    Done
                </Button>
            </div>
        </div>
    );
}
