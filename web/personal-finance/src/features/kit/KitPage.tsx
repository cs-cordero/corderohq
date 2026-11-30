import { type ReactNode, useId, useState } from "react";
import LeaveDialog from "../../components/LeaveDialog";
import LockedMonthBanner from "../../components/LockedMonthBanner";
import Money from "../../components/Money";
import MonthStateTag from "../../components/MonthStateTag";
import MonthStepper from "../../components/MonthStepper";
import PageHeader from "../../components/PageHeader";
import SaveBar from "../../components/SaveBar";
import { addMonths, currentYearMonth, formatMonthName } from "../../format";
import table from "../../styles/table.module.css";
import typeStyles from "../../styles/type.module.css";
import Button, { LinkButton } from "../../ui/Button";
import ChoiceTile from "../../ui/ChoiceTile";
import { cx } from "../../ui/cx";
import EmptyState from "../../ui/EmptyState";
import ErrorNotice from "../../ui/ErrorNotice";
import Field from "../../ui/Field";
import Icon, { ICON_NAMES } from "../../ui/Icon";
import IconButton from "../../ui/IconButton";
import InlineConfirm from "../../ui/InlineConfirm";
import Kpi, { KpiRow } from "../../ui/Kpi";
import MoneyInput from "../../ui/MoneyInput";
import MonthPicker from "../../ui/MonthPicker";
import MoveButtons from "../../ui/MoveButtons";
import Pagination from "../../ui/Pagination";
import ProgressBar from "../../ui/ProgressBar";
import SegmentedControl from "../../ui/SegmentedControl";
import Select from "../../ui/Select";
import Switch from "../../ui/Switch";
import Tag from "../../ui/Tag";
import TextInput from "../../ui/TextInput";
import Toggletip, { InfoMark } from "../../ui/Toggletip";
import styles from "./KitPage.module.css";
import PatternDemo from "./PatternDemo";

// The kit gallery. It shows each shared component in each state, in the light theme and in the dark
// theme side by side. Only a dev stage has this page. All data is sample data from the mockups.

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className={styles.section}>
            <h2 className={styles.sectionTitle}>{title}</h2>
            <div className={styles.themes}>
                <div data-theme="light" className={styles.panel}>
                    {children}
                </div>
                <div data-theme="dark" className={styles.panel}>
                    {children}
                </div>
            </div>
        </section>
    );
}

function Row({ label, children }: { label?: string; children: ReactNode }) {
    return (
        <div className={styles.specimen}>
            {label && <div className={typeStyles.label}>{label}</div>}
            <div className={styles.row}>{children}</div>
        </div>
    );
}

function Buttons() {
    const [busy, setBusy] = useState(false);
    const [order, setOrder] = useState(["Fixed expenses", "Variable expenses"]);
    return (
        <>
            <Row label="Variants">
                <Button variant="primary">New category</Button>
                <Button variant="secondary">New group</Button>
                <Button variant="warn">Delete group</Button>
                <Button variant="quiet">Clear filters</Button>
                <Button variant="strong">Stay on this page</Button>
                <Button variant="save" icon="check">
                    Save changes
                </Button>
            </Row>
            <Row label="Sizes: row, form, page">
                <Button size="row" icon="revert">
                    Revert
                </Button>
                <Button size="form">Cancel</Button>
                <Button size="page" variant="primary" icon="upload">
                    Import CSV
                </Button>
                <LinkButton to="/kit" variant="primary" size="page">
                    Record November
                </LinkButton>
            </Row>
            <Row label="Disabled and busy">
                <Button variant="primary" disabled>
                    Add category
                </Button>
                <Button variant="save" icon="check" disabled>
                    Save changes
                </Button>
                <Button
                    variant="primary"
                    busy={busy}
                    busyLabel="Adding…"
                    onClick={() => {
                        setBusy(true);
                        window.setTimeout(() => setBusy(false), 1500);
                    }}
                >
                    Add transaction
                </Button>
            </Row>
            <Row label="Icon buttons">
                <IconButton icon="close" label="Remove deduction" look="muted" />
                <IconButton icon="plus" label="Add deduction" />
                <IconButton icon="flip" label="Flip the sign" />
                <IconButton icon="chevronLeft" label="Previous month" size="page" iconSize={16} />
                <IconButton icon="close" label="Dismiss" look="bare" iconSize={14} />
            </Row>
            <Row label="Move buttons: group, row">
                {order.map((name, i) => (
                    <MoveButtons
                        key={name}
                        name={name}
                        size="group"
                        upDisabled={i === 0}
                        downDisabled={i === order.length - 1}
                        onUp={() => setOrder([...order].reverse())}
                        onDown={() => setOrder([...order].reverse())}
                    />
                ))}
                <MoveButtons name="Groceries" onUp={() => undefined} onDown={() => undefined} upDisabled />
            </Row>
            <Row label="Icons">
                {ICON_NAMES.map((name) => (
                    <span key={name} title={name} className={styles.icon}>
                        <Icon name={name} />
                    </span>
                ))}
            </Row>
        </>
    );
}

/** A money input with its value under it, to show what the input reports. */
function MoneySpecimen({
    label,
    start,
    allowNegative,
    allowBlank,
    currencySymbol,
}: {
    label: string;
    start: number | null;
    allowNegative?: boolean;
    allowBlank?: boolean;
    currencySymbol?: string;
}) {
    const [value, setValue] = useState(start);
    return (
        <Field label={label}>
            <MoneyInput
                value={value}
                onChange={setValue}
                allowNegative={allowNegative}
                allowBlank={allowBlank}
                currencySymbol={currencySymbol}
            />
            <div className={styles.readout}>Value: {value === null ? "null" : value.toLocaleString("en-US")}</div>
        </Field>
    );
}

/** A month picker with its value under it. */
function MonthSpecimen({
    label,
    start,
    min,
    max,
    allowBlank,
    align,
}: {
    label: string;
    start: string;
    min?: string;
    max?: string;
    allowBlank?: boolean;
    align?: "left" | "right";
}) {
    const [value, setValue] = useState(start);
    return (
        <Field label={label}>
            <MonthPicker value={value} onChange={setValue} min={min} max={max} allowBlank={allowBlank} align={align} />
            <div className={styles.readout}>Value: {value === "" ? '""' : value}</div>
        </Field>
    );
}

function Inputs() {
    const [name, setName] = useState("Pet care");
    const [groupName, setGroupName] = useState("Fixed expenses");
    const [amount, setAmount] = useState<number | null>(1_100_000_000);
    const [newAmount, setNewAmount] = useState<number | null>(1_200_000_000);
    const [month, setMonth] = useState("2027-06");
    const [group, setGroup] = useState("variable");
    return (
        <>
            <Row label="Fields">
                <Field label="Name">
                    <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pet care" />
                </Field>
                <Field label="Group">
                    <Select value={group} onChange={(e) => setGroup(e.target.value)}>
                        <option value="fixed">Fixed expenses</option>
                        <option value="semi">Semi-fixed expenses</option>
                        <option value="variable">Variable expenses</option>
                    </Select>
                </Field>
                <Field label="Monthly amount">
                    <MoneyInput value={amount} onChange={setAmount} />
                </Field>
                <Field label="Last month">
                    <MonthPicker value={month} onChange={setMonth} />
                </Field>
            </Row>
            <Row label="States: placeholder, changed, invalid, disabled">
                <Field label="Explanation">
                    <TextInput placeholder="Required" />
                </Field>
                <Field label="New amount">
                    <MoneyInput value={newAmount} onChange={setNewAmount} changed />
                </Field>
                <Field label="Name" problem="A group with that name already exists.">
                    <TextInput value={groupName} onChange={(e) => setGroupName(e.target.value)} />
                </Field>
                <Field label="Amount">
                    <MoneyInput value={350_000_000} onChange={() => undefined} disabled />
                </Field>
            </Row>
            <Row label="Money input: the value it reports, in millionths">
                <MoneySpecimen label="Empty, not blank" start={null} />
                <MoneySpecimen label="Zero from the parent" start={0} />
                <MoneySpecimen label="Can be blank" start={null} allowBlank />
                <MoneySpecimen label="Can be negative" start={-25_500_000} allowNegative />
                <MoneySpecimen label="Euro" start={1_234_560_000} currencySymbol="€" />
                <MoneySpecimen label="No symbol" start={1_234_560_000} currencySymbol="" />
            </Row>
            <Row label="Month picker: a range, and a month that can be blank">
                <MonthSpecimen
                    label="Next 12 months"
                    start={currentYearMonth()}
                    min={currentYearMonth()}
                    max={addMonths(currentYearMonth(), 11)}
                />
                <MonthSpecimen label="Payoff month, can be blank" start="" allowBlank />
                <MonthSpecimen label="Near the right edge" start="2026-03" align="right" />
            </Row>
            <Row label="Sizes: row, form, page">
                <TextInput size="row" aria-label="Row size" placeholder="36px" />
                <TextInput size="form" aria-label="Form size" placeholder="40px" />
                <TextInput size="page" aria-label="Page size" placeholder="44px" />
                <Select size="row" aria-label="Row size select" defaultValue="">
                    <option value="">Choose…</option>
                </Select>
            </Row>
        </>
    );
}

function Choices() {
    // Each panel needs its own radio group name, else the two panels share one group.
    const scopeName = useId();
    const [scope, setScope] = useState<"THIS_MONTH" | "FORWARD">("FORWARD");
    const [owners, setOwners] = useState({ you: true, spouse: false });
    const [mode, setMode] = useState<"allocate" | "arrange">("allocate");
    const [range, setRange] = useState<"12m" | "3y" | "all">("12m");
    const [type, setType] = useState<"budget" | "off" | "skip">("budget");
    const [showSkip, setShowSkip] = useState(false);
    const [showDeactivated, setShowDeactivated] = useState(true);
    return (
        <>
            <Row label="Choice tiles: radio">
                <fieldset className={styles.fieldset}>
                    <legend className={cx(typeStyles.label, styles.legend)}>Applies to</legend>
                    <div className={styles.tilePair}>
                        <ChoiceTile
                            type="radio"
                            name={scopeName}
                            icon="pin"
                            checked={scope === "THIS_MONTH"}
                            onChange={() => setScope("THIS_MONTH")}
                        >
                            This month only
                        </ChoiceTile>
                        <ChoiceTile
                            type="radio"
                            name={scopeName}
                            icon="arrowFromBar"
                            checked={scope === "FORWARD"}
                            onChange={() => setScope("FORWARD")}
                        >
                            From this month on
                        </ChoiceTile>
                    </div>
                </fieldset>
            </Row>
            <Row label="Choice tiles: check box">
                <ChoiceTile type="checkbox" checked={owners.you} onChange={(you) => setOwners({ ...owners, you })}>
                    You
                </ChoiceTile>
                <ChoiceTile
                    type="checkbox"
                    checked={owners.spouse}
                    onChange={(spouse) => setOwners({ ...owners, spouse })}
                >
                    Spouse
                </ChoiceTile>
                <ChoiceTile type="checkbox" checked={false} onChange={() => undefined} disabled>
                    Disabled
                </ChoiceTile>
            </Row>
            <Row label="Segmented controls">
                <SegmentedControl
                    label="Mode"
                    size="page"
                    value={mode}
                    onChange={setMode}
                    options={[
                        { value: "allocate", label: "Allocate" },
                        { value: "arrange", label: "Arrange" },
                    ]}
                />
                <SegmentedControl
                    label="Range"
                    look="joined"
                    size="page"
                    value={range}
                    onChange={setRange}
                    options={[
                        { value: "12m", label: "12M" },
                        { value: "3y", label: "3Y" },
                        { value: "all", label: "All" },
                    ]}
                />
                <SegmentedControl
                    label="Type"
                    value={type}
                    onChange={setType}
                    options={[
                        { value: "budget", label: "Budget" },
                        { value: "off", label: "Off-budget" },
                        { value: "skip", label: "Skip" },
                    ]}
                />
            </Row>
            <Row label="Switch">
                <Switch checked={showSkip} onChange={setShowSkip}>
                    Show Skip
                </Switch>
                <Switch checked={showDeactivated} onChange={setShowDeactivated}>
                    Show deactivated (2)
                </Switch>
            </Row>
        </>
    );
}

function Tags() {
    return (
        <>
            <Row label="Month state tags (from the current date)">
                <MonthStateTag month={addMonths(currentYearMonth(), -2)} />
                <MonthStateTag month={addMonths(currentYearMonth(), -1)} />
                <MonthStateTag month={currentYearMonth()} />
                <MonthStateTag month={addMonths(currentYearMonth(), 1)} />
            </Row>
            <Row label="Page tags">
                <Tag size="page" filled>
                    Locked
                </Tag>
                <Tag size="page" tone="warn">
                    Grace period · locks after Nov 7
                </Tag>
                <Tag size="page" tone="accent">
                    Current
                </Tag>
            </Row>
            <Row label="Row tags">
                <Tag tone="accent">Unsaved</Tag>
                <Tag tone="accent">New</Tag>
                <Tag>Inactive</Tag>
                <Tag>Deactivated · Sep 2026</Tag>
                <Tag tone="warn">Needs review</Tag>
            </Row>
        </>
    );
}

function Tips() {
    return (
        <Row label="Toggletips: click, tap, or hover. Escape closes.">
            <span className={styles.figureWithTip}>
                <Toggletip label="This month only" tip="This month only" align="right" className={styles.marker}>
                    <Icon name="pin" size={13} />
                </Toggletip>
                <Money value={600_000_000} />
            </span>
            <span className={styles.figureWithTip}>
                <Toggletip
                    label="Changes here, carries forward"
                    tip="Changes here, carries forward"
                    align="right"
                    className={styles.marker}
                >
                    <Icon name="arrowFromBar" size={13} />
                </Toggletip>
                <Money value={1_100_000_000} />
            </span>
            <span className={cx(typeStyles.label, styles.labelWithTip)}>
                Invested
                <Toggletip label="About Invested" tip="Includes only non-real estate assets">
                    <InfoMark />
                </Toggletip>
            </span>
        </Row>
    );
}

function Figures() {
    return (
        <>
            <KpiRow label="Top line">
                <Kpi label="Planned net income" value={<Money value={8_622_000_000} />} />
                <Kpi label="Budgeted" value={<Money value={8_622_000_000} />} />
                <Kpi label="Left to assign" value={<Money value={-120_000_000} />} tone="warn" />
                <Kpi label="Spent" value={<Money value={1_904_390_000} />} />
                <Kpi
                    label="Invested"
                    value={<Money value={412_880_000_000} cents={false} />}
                    tip="Includes only non-real estate assets"
                />
            </KpiRow>
            <Row label="Month progress">
                <div className={styles.progress}>
                    <div className={cx(typeStyles.label, styles.progressText)}>
                        <span>
                            Spent <span className={cx(typeStyles.num, styles.progressFigure)}>22%</span> of budget
                        </span>
                        <span>27% of the month elapsed</span>
                    </div>
                    <ProgressBar look="month" value={22} marker={27} />
                </div>
            </Row>
            <Row label="Row bars: normal, over budget, refund">
                <ProgressBar value={64} className={styles.rowBar} />
                <ProgressBar value={115} tone="warn" className={styles.rowBar} />
                <ProgressBar value={-10} className={styles.rowBar} />
            </Row>
            <Row label="Money: cents, whole dollars, always a sign, rounding">
                <Money value={2_279_030_000} />
                <Money value={1_023_763_000_000} cents={false} />
                <Money value={20_000_000} sign="always" />
                <Money value={-24_990_000} />
                <Money value={-4_000} />
            </Row>
        </>
    );
}

// Sample rows from the Main mockup.
const TABLE_ROWS = [
    { name: "Utilities", budget: 260_000_000, actual: 58_100_000 },
    { name: "Groceries", budget: 1_100_000_000, actual: 1_183_670_000 },
    { name: "Transportation", budget: 380_000_000, actual: 0 },
    { name: "Healthcare", budget: 200_000_000, actual: 18_490_000 },
];

function Table() {
    const budget = TABLE_ROWS.reduce((sum, r) => sum + r.budget, 0);
    const actual = TABLE_ROWS.reduce((sum, r) => sum + r.actual, 0);
    return (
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
                            Actual
                        </th>
                        <th scope="col" className={cx(table.head, table.num)}>
                            Remaining
                        </th>
                    </tr>
                </thead>
                <tbody>
                    <tr className={table.group}>
                        <th scope="rowgroup">Semi-fixed expenses</th>
                        <td className={table.num}>
                            <Money value={budget} />
                        </td>
                        <td className={table.num}>
                            <Money value={actual} />
                        </td>
                        <td className={table.num}>
                            <Money value={budget - actual} />
                        </td>
                    </tr>
                    {TABLE_ROWS.map((r) => (
                        <tr key={r.name} className={table.row}>
                            <th scope="row">{r.name}</th>
                            <td className={table.num}>
                                <Money value={r.budget} />
                            </td>
                            <td className={cx(table.num, r.actual === 0 && table.muted)}>
                                {r.actual === 0 ? "—" : <Money value={r.actual} />}
                            </td>
                            <td className={cx(table.num, r.budget < r.actual && table.warn)}>
                                <Money value={r.budget - r.actual} />
                            </td>
                        </tr>
                    ))}
                </tbody>
                <tbody>
                    <tr className={table.total}>
                        <th scope="row">Total</th>
                        <td className={table.num}>
                            <Money value={budget} />
                        </td>
                        <td className={table.num}>
                            <Money value={actual} />
                        </td>
                        <td className={table.num}>
                            <Money value={budget - actual} />
                        </td>
                    </tr>
                    <tr className={table.extra}>
                        <th scope="row">Off-budget</th>
                        <td className={table.num}>
                            <Money value={0} />
                        </td>
                        <td className={table.num}>
                            <Money value={186_400_000} />
                        </td>
                        <td />
                    </tr>
                </tbody>
            </table>
        </div>
    );
}

function Notices() {
    const [confirm, setConfirm] = useState<"none" | "plain" | "explain">("none");
    const [page, setPage] = useState(0);
    const [leaveOpen, setLeaveOpen] = useState(false);
    const locked = addMonths(currentYearMonth(), -2);
    return (
        <>
            <Row label="Locked month banner (the button shows only to an admin user)">
                <div className={styles.full}>
                    <LockedMonthBanner
                        month={locked}
                        message={`${formatMonthName(locked)} is locked. Amounts can only change with the admin override.`}
                    />
                </div>
            </Row>
            <Row label="Inline confirm">
                <div className={styles.full}>
                    {confirm === "none" && (
                        <div className={styles.row}>
                            <Button variant="warn" size="row" onClick={() => setConfirm("plain")}>
                                Delete group
                            </Button>
                            <Button variant="warn" size="row" onClick={() => setConfirm("explain")}>
                                Deactivate
                            </Button>
                        </div>
                    )}
                    {confirm === "plain" && (
                        <InlineConfirm
                            label="Delete group Variable expenses"
                            text="Delete Variable expenses? It has no categories."
                            actionLabel="Delete group"
                            onConfirm={() => setConfirm("none")}
                            onCancel={() => setConfirm("none")}
                        />
                    )}
                    {confirm === "explain" && (
                        <InlineConfirm
                            label="Deactivate Gifts"
                            text="Deactivate Gifts from this month on?"
                            actionLabel="Deactivate"
                            explanation
                            onConfirm={() => setConfirm("none")}
                            onCancel={() => setConfirm("none")}
                        />
                    )}
                </div>
            </Row>
            <Row label="Error notice">
                <div className={styles.full}>
                    <ErrorNotice error={new Error("Failed to fetch")} onRetry={() => undefined} />
                </div>
            </Row>
            <Row label="Pagination">
                <div className={styles.full}>
                    <Pagination page={page} pageSize={6} total={16} onPageChange={setPage} label="For review" />
                </div>
            </Row>
            <Row label="Empty state">
                <EmptyState
                    title={`No budget for ${formatMonthName(currentYearMonth())} yet`}
                    text="Plan your income, then give each category an amount."
                    actions={
                        <>
                            <LinkButton to="/kit" variant="primary" size="page">
                                Set up allocations
                            </LinkButton>
                            <LinkButton to="/kit" size="page">
                                Plan income
                            </LinkButton>
                        </>
                    }
                />
            </Row>
            <Row label="Save bar: changes, a problem, an error, saved">
                <div className={styles.full}>
                    <SaveBar
                        count={3}
                        onSave={() => undefined}
                        onDiscard={() => undefined}
                        className={styles.staticBar}
                    />
                    <SaveBar
                        count={2}
                        status="1 row needs an explanation"
                        saveDisabled
                        onSave={() => undefined}
                        onDiscard={() => undefined}
                        className={styles.staticBar}
                    />
                    <SaveBar
                        count={2}
                        status="The server did not accept the change. Try again."
                        statusTone="error"
                        saveLabel="Save November"
                        onSave={() => undefined}
                        onDiscard={() => undefined}
                        className={styles.staticBar}
                    />
                    <SaveBar
                        count={0}
                        savedMessage="Saved 3 changes"
                        onDismissSaved={() => undefined}
                        onSave={() => undefined}
                        onDiscard={() => undefined}
                        className={styles.staticBar}
                    />
                </div>
            </Row>
            <Row label="Leave dialog">
                <Button onClick={() => setLeaveOpen(true)}>Open the leave dialog</Button>
                <LeaveDialog open={leaveOpen} onStay={() => setLeaveOpen(false)} onLeave={() => setLeaveOpen(false)} />
            </Row>
        </>
    );
}

export default function KitPage() {
    const [month, setMonth] = useState(currentYearMonth());
    return (
        <div className={styles.page}>
            <PageHeader
                title="UI kit"
                tag={<MonthStateTag month={month} />}
                back={{ to: "/", label: "Summary" }}
                actions={<MonthStepper value={month} onChange={setMonth} max={addMonths(currentYearMonth(), 12)} />}
            />
            <Section title="Buttons">
                <Buttons />
            </Section>
            <Section title="Inputs">
                <Inputs />
            </Section>
            <Section title="Choices">
                <Choices />
            </Section>
            <Section title="Tags">
                <Tags />
            </Section>
            <Section title="Help text">
                <Tips />
            </Section>
            <Section title="Figures">
                <Figures />
            </Section>
            <Section title="Table">
                <Table />
            </Section>
            <Section title="Notices and dialogs">
                <Notices />
            </Section>
            <section className={styles.section}>
                <h2 className={styles.sectionTitle}>Pattern: pending changes, the save bar, and the leave guard</h2>
                <p className={styles.note}>
                    Change an amount, then go to another page. The leave dialog opens. Turn on the switch to make the
                    next save fail.
                </p>
                <PatternDemo />
            </section>
        </div>
    );
}
