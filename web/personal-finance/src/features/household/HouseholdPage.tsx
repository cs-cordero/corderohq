import { useState } from "react";
import { ApiError } from "@corderohq/shared/apiError";
import {
    createPerson,
    deletePerson,
    fetchAllAccounts,
    fetchAllIncomeSources,
    fetchProfile,
    updatePerson,
} from "../../api";
import LeaveDialog from "@corderohq/shared/components/LeaveDialog";
import PageHeader from "@corderohq/shared/components/PageHeader";
import SaveBar from "@corderohq/shared/components/SaveBar";
import { currentYearMonth, formatYearMonth } from "../../format";
import { useAsyncData } from "@corderohq/shared/hooks/useAsyncData";
import { useLeaveGuard } from "@corderohq/shared/hooks/useLeaveGuard";
import { useSavedFlash } from "@corderohq/shared/hooks/useSavedFlash";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import Button from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import { describeError } from "@corderohq/shared/ui/describeError";
import EmptyState from "@corderohq/shared/ui/EmptyState";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import MonthPicker from "../../ui/MonthPicker";
import Tag from "@corderohq/shared/ui/Tag";
import TextInput from "@corderohq/shared/ui/TextInput";
import {
    draftOf,
    ownershipOf,
    pendingTag,
    type PersonDraft,
    personProblems,
    savedText,
    type SaveStep,
    saveSteps,
} from "./household.logic";
import styles from "./Household.module.css";

async function loadHousehold() {
    const [people, accounts, sources] = await Promise.all([
        fetchProfile(),
        fetchAllAccounts(),
        fetchAllIncomeSources(),
    ]);
    return { people, accounts, sources };
}

/** The name and the birth month in a form: the add form, or the edit of one person. */
interface PersonForm {
    name: string;
    birthYearMonth: string;
}

const _EMPTY_FORM: PersonForm = { name: "", birthYearMonth: "" };

/** Send one step of the save. A 409 from a delete means that the person owns something now. */
async function runStep(step: SaveStep): Promise<string | null> {
    switch (step.kind) {
        case "delete":
            try {
                await deletePerson(step.personId);
            } catch (err) {
                if (err instanceof ApiError && err.status === 409) {
                    throw new Error(`${step.name} still owns accounts or income sources. Reload the page.`, {
                        cause: err,
                    });
                }
                throw err;
            }
            return null;
        case "update":
            await updatePerson(step.personId, {
                ...(step.name !== undefined ? { name: step.name } : {}),
                ...(step.birthYearMonth !== undefined ? { birthYearMonth: step.birthYearMonth } : {}),
            });
            return null;
        case "create":
            return (await createPerson(step.name, step.birthYearMonth)).personId;
    }
}

/** The people of the household. The changes collect in a draft, and the save bar saves them together. */
export default function HouseholdPage() {
    const { data, error, reload } = useAsyncData("household", loadHousehold);
    const [draft, setDraft] = useState<PersonDraft[] | null>(null);
    const [adding, setAdding] = useState<PersonForm | null>(null);
    const [editing, setEditing] = useState<(PersonForm & { key: string }) | null>(null);
    const [newCount, setNewCount] = useState(0);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const saved = useSavedFlash();
    const currentMonth = currentYearMonth();

    const server = data?.people ?? [];
    const people = draft ?? draftOf(server);
    const steps = saveSteps(server, people);
    const addDirty = adding !== null && (adding.name.trim() !== "" || adding.birthYearMonth !== "");
    const guard = useLeaveGuard(steps.length > 0 || addDirty || editing !== null);

    const change = (next: PersonDraft[]) => {
        setDraft(next);
        setSaveError(null);
        saved.dismiss();
    };

    const openAdd = () => setAdding(adding ?? _EMPTY_FORM);
    const addProblems = adding ? personProblems(adding.name, adding.birthYearMonth, people, currentMonth) : {};
    const add = () => {
        if (!adding) return;
        change([
            ...people,
            { key: `new-${newCount}`, name: adding.name.trim(), birthYearMonth: adding.birthYearMonth },
        ]);
        setNewCount((n) => n + 1);
        setAdding(null);
    };

    const editProblems = editing
        ? personProblems(editing.name, editing.birthYearMonth, people, currentMonth, editing.key)
        : {};
    const finishEdit = () => {
        if (!editing) return;
        const { key, name, birthYearMonth } = editing;
        change(people.map((p) => (p.key === key ? { ...p, name: name.trim(), birthYearMonth } : p)));
        setEditing(null);
    };

    const save = async () => {
        const count = steps.length;
        let working = people;
        let ok = false;
        setSaving(true);
        setSaveError(null);
        try {
            for (const step of steps) {
                const createdId = await runStep(step);
                // A created person gets its id in the draft at once, so a second Save does not create it again.
                if (step.kind === "create" && createdId) {
                    working = working.map((p) => (p.key === step.key ? { ...p, personId: createdId } : p));
                    setDraft(working);
                }
            }
            ok = true;
            saved.show(savedText(count));
        } catch (err) {
            setSaveError(describeError(err));
        } finally {
            await reload();
            setSaving(false);
            if (ok) setDraft(null);
        }
    };

    let status = "Ready to save";
    if (saveError !== null) status = saveError;
    else if (editing !== null) status = "Finish the edit first.";

    const addButton = (
        <Button variant="primary" size="page" onClick={openAdd} disabled={adding !== null || saving}>
            Add person
        </Button>
    );

    return (
        <div className={styles.page}>
            <PageHeader title="Household" actions={data !== null && addButton} />

            {error !== null && <ErrorNotice error={error} onRetry={() => void reload()} />}
            {data === null && error === null && <p className={styles.loading}>Loading…</p>}

            {adding && (
                <section aria-label="Add person" className={styles.addForm}>
                    <Field
                        label="Name"
                        className={styles.nameField}
                        problem={adding.name.trim() !== "" ? addProblems.name : undefined}
                    >
                        <TextInput
                            placeholder="e.g. Alex"
                            maxLength={100}
                            value={adding.name}
                            onChange={(e) => setAdding({ ...adding, name: e.target.value })}
                        />
                    </Field>
                    <Field label="Birth month" problem={adding.birthYearMonth !== "" ? addProblems.birth : undefined}>
                        <MonthPicker
                            value={adding.birthYearMonth}
                            onChange={(birthYearMonth) => setAdding({ ...adding, birthYearMonth })}
                            max={currentMonth}
                            allowBlank
                            placeholder="Choose…"
                        />
                    </Field>
                    <div className={styles.formButtons}>
                        <Button onClick={() => setAdding(null)}>Cancel</Button>
                        <Button
                            variant="primary"
                            size="form"
                            disabled={addProblems.name !== undefined || addProblems.birth !== undefined}
                            onClick={add}
                        >
                            Add person
                        </Button>
                    </div>
                </section>
            )}

            {data !== null && people.length > 0 && (
                <section aria-label="People" className={styles.people}>
                    {people.map((person) => {
                        const owned = ownershipOf(person.personId, data.accounts, data.sources);
                        const tag = pendingTag(server, person);
                        const open = editing?.key === person.key ? editing : null;
                        const alone = people.length === 1 && !owned.owns;
                        return (
                            <div key={person.key} className={cx(styles.person, open && styles.editingPerson)}>
                                <div className={styles.details}>
                                    {open ? (
                                        <div className={styles.editForm}>
                                            <Field
                                                label="Name"
                                                problem={editProblems.name}
                                                className={styles.nameField}
                                            >
                                                <TextInput
                                                    maxLength={100}
                                                    value={open.name}
                                                    onChange={(e) => setEditing({ ...open, name: e.target.value })}
                                                />
                                            </Field>
                                            <Field label="Birth month" problem={editProblems.birth}>
                                                <MonthPicker
                                                    value={open.birthYearMonth}
                                                    onChange={(birthYearMonth) =>
                                                        setEditing({ ...open, birthYearMonth })
                                                    }
                                                    max={currentMonth}
                                                />
                                            </Field>
                                            <div className={styles.formButtons}>
                                                <Button onClick={() => setEditing(null)}>Cancel</Button>
                                                <Button
                                                    variant="strong"
                                                    size="form"
                                                    disabled={
                                                        editProblems.name !== undefined ||
                                                        editProblems.birth !== undefined
                                                    }
                                                    onClick={finishEdit}
                                                >
                                                    Done
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className={styles.nameRow}>
                                            <h2 className={styles.name}>{person.name}</h2>
                                            {tag && <Tag tone="accent">{tag}</Tag>}
                                        </div>
                                    )}
                                    <dl className={styles.facts}>
                                        {!open && (
                                            <>
                                                <dt className={typeStyles.label}>Birth month</dt>
                                                <dd>{formatYearMonth(person.birthYearMonth)}</dd>
                                            </>
                                        )}
                                        {alone ? (
                                            <>
                                                <dt className={typeStyles.label}>Owns</dt>
                                                <dd className={styles.muted}>No income sources or accounts yet</dd>
                                            </>
                                        ) : (
                                            <>
                                                <dt className={typeStyles.label}>Income sources</dt>
                                                <dd className={cx(owned.sources === "None" && styles.muted)}>
                                                    {owned.sources}
                                                </dd>
                                                <dt className={typeStyles.label}>Accounts</dt>
                                                <dd className={cx(owned.accounts === "None" && styles.muted)}>
                                                    {owned.accounts}
                                                </dd>
                                            </>
                                        )}
                                    </dl>
                                </div>
                                <div className={styles.actions}>
                                    <div className={styles.actionButtons}>
                                        <Button
                                            size="row"
                                            disabled={editing !== null || saving}
                                            onClick={() =>
                                                setEditing({
                                                    key: person.key,
                                                    name: person.name,
                                                    birthYearMonth: person.birthYearMonth,
                                                })
                                            }
                                        >
                                            Edit
                                        </Button>
                                        <Button
                                            size="row"
                                            variant="warn"
                                            disabled={owned.owns || open !== null || saving}
                                            onClick={() => change(people.filter((p) => p.key !== person.key))}
                                        >
                                            Remove
                                        </Button>
                                    </div>
                                    {owned.owns && (
                                        <span className={styles.removeHint}>
                                            Can’t remove while they own income sources or accounts
                                        </span>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </section>
            )}

            {data !== null && people.length <= 1 && !adding && (
                <EmptyState
                    title={people.length === 1 ? "Just you so far" : "No one in the household yet"}
                    text={
                        people.length === 1
                            ? "Add your spouse or partner so income sources and accounts can be owned jointly."
                            : "Add yourself first. Income sources and accounts need an owner."
                    }
                    actions={addButton}
                />
            )}

            <SaveBar
                count={steps.length}
                editing={editing !== null}
                status={status}
                statusTone={saveError !== null ? "error" : "normal"}
                onSave={() => void save()}
                onDiscard={() => {
                    setDraft(null);
                    setEditing(null);
                    setSaveError(null);
                }}
                saving={saving}
                saveDisabled={steps.length === 0 || editing !== null}
                savedMessage={saved.message}
                onDismissSaved={saved.dismiss}
            />

            <LeaveDialog open={guard.open} onStay={guard.stay} onLeave={guard.leave} />
        </div>
    );
}
