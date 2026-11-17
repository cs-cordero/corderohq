import { useState } from "react";
import LeaveDialog from "../../components/LeaveDialog";
import Money from "../../components/Money";
import SaveBar from "../../components/SaveBar";
import { useDraftMap } from "../../hooks/useDraftMap";
import { useLeaveGuard } from "../../hooks/useLeaveGuard";
import { useSavedFlash } from "../../hooks/useSavedFlash";
import table from "../../styles/table.module.css";
import typeStyles from "../../styles/type.module.css";
import Button from "../../ui/Button";
import { cx } from "../../ui/cx";
import MoneyInput, { readMoneyInput } from "../../ui/MoneyInput";
import Switch from "../../ui/Switch";
import styles from "./KitPage.module.css";

interface DemoRow {
    id: string;
    name: string;
    amount: number;
}

// Sample categories from the mockups.
const START_ROWS: DemoRow[] = [
    { id: "groceries", name: "Groceries", amount: 1_100_000_000 },
    { id: "restaurants", name: "Restaurants", amount: 350_000_000 },
    { id: "utilities", name: "Utilities", amount: 260_000_000 },
    { id: "gifts", name: "Gifts", amount: 120_000_000 },
];

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * The full pattern of a page with pending changes: a draft for each changed row, the save bar, the saved
 * message, and the leave guard. The save is a fake request.
 */
export default function PatternDemo() {
    const [rows, setRows] = useState(START_ROWS);
    const { drafts, set, remove, clear } = useDraftMap<string>();
    const [failNext, setFailNext] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const saved = useSavedFlash();

    // A pending change is a draft with a valid amount that differs from the saved amount.
    const changes = rows.flatMap((row) => {
        const raw = drafts.get(row.id);
        if (raw === undefined) return [];
        const parsed = readMoneyInput(raw);
        return [{ row, parsed, changed: parsed.value !== row.amount }];
    });
    const pending = changes.filter((c) => c.changed);
    const problems = changes.filter((c) => c.parsed.invalid || c.parsed.value === null).length;

    const guard = useLeaveGuard(pending.length > 0);

    const save = async () => {
        setSaving(true);
        setSaveError(null);
        await wait(700);
        setSaving(false);
        if (failNext) {
            setFailNext(false);
            setSaveError("The server did not accept the change. Try again.");
            return;
        }
        setRows((current) =>
            current.map((row) => {
                const change = pending.find((c) => c.row.id === row.id);
                return change && change.parsed.value !== null ? { ...row, amount: change.parsed.value } : row;
            }),
        );
        clear();
        saved.show(`Saved ${pending.length} ${pending.length === 1 ? "change" : "changes"}`);
    };

    let status: string | undefined;
    if (saveError) {
        status = saveError;
    } else if (problems > 0) {
        status = `${problems} ${problems === 1 ? "row needs" : "rows need"} an amount of $0 or more`;
    }

    return (
        <div className={styles.demo}>
            <div className={styles.demoControls}>
                <Switch checked={failNext} onChange={setFailNext}>
                    Fail the next save
                </Switch>
            </div>
            <div className={table.scroll}>
                <table className={table.table}>
                    <thead>
                        <tr>
                            <th scope="col" className={table.head}>
                                Category
                            </th>
                            <th scope="col" className={cx(table.head, table.num)}>
                                Budgeted
                            </th>
                            <th scope="col" className={cx(table.head, table.num)}>
                                New amount
                            </th>
                            <th scope="col" className={table.head}>
                                <span className={typeStyles.srOnly}>Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => {
                            const raw = drafts.get(row.id);
                            const parsed = readMoneyInput(raw ?? "");
                            return (
                                <tr key={row.id} className={table.row}>
                                    <th scope="row">{row.name}</th>
                                    <td className={table.num}>
                                        <Money value={row.amount} />
                                    </td>
                                    <td className={table.num}>
                                        <MoneyInput
                                            size="row"
                                            aria-label={`New amount for ${row.name}`}
                                            raw={raw ?? (row.amount / 1_000_000).toFixed(2)}
                                            changed={raw !== undefined && parsed.value !== row.amount}
                                            invalid={raw !== undefined && parsed.value === null}
                                            onChange={(value) => set(row.id, value.raw)}
                                            className={styles.amountInput}
                                        />
                                    </td>
                                    <td>
                                        {raw !== undefined && (
                                            <Button size="row" icon="revert" onClick={() => remove(row.id)}>
                                                Revert
                                            </Button>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            <SaveBar
                count={pending.length}
                status={status}
                statusTone={saveError ? "error" : "normal"}
                onSave={() => void save()}
                onDiscard={() => {
                    clear();
                    setSaveError(null);
                }}
                saving={saving}
                saveDisabled={problems > 0 || pending.length === 0}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />
            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
