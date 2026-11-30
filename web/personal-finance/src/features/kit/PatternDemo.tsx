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
import MoneyInput from "../../ui/MoneyInput";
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
    const { drafts, set, remove, clear } = useDraftMap<number>();
    const [failNext, setFailNext] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const saved = useSavedFlash();

    // A pending change is a draft amount that differs from the saved amount.
    const pending = rows.flatMap((row) => {
        const amount = drafts.get(row.id);
        return amount === undefined || amount === row.amount ? [] : [{ row, amount }];
    });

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
                return change ? { ...row, amount: change.amount } : row;
            }),
        );
        clear();
        saved.show(`Saved ${pending.length} ${pending.length === 1 ? "change" : "changes"}`);
    };

    const status = saveError ?? undefined;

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
                            const amount = drafts.get(row.id);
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
                                            value={amount ?? row.amount}
                                            changed={amount !== undefined && amount !== row.amount}
                                            onChange={(value) => set(row.id, value ?? 0)}
                                            className={styles.amountInput}
                                        />
                                    </td>
                                    <td>
                                        {/* The button is always there, so its column keeps its width. */}
                                        <Button
                                            size="row"
                                            icon="revert"
                                            onClick={() => remove(row.id)}
                                            className={cx(amount === undefined && table.reserved)}
                                        >
                                            Revert
                                        </Button>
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
                saveDisabled={pending.length === 0}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />
            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
