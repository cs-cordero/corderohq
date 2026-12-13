import { useId, useState } from "react";
import typeStyles from "@corderohq/shared/styles/type.module.css";
import type { Account } from "../../types";
import Button, { LinkButton } from "@corderohq/shared/ui/Button";
import { cx } from "@corderohq/shared/ui/cx";
import ErrorNotice from "@corderohq/shared/ui/ErrorNotice";
import Field from "@corderohq/shared/ui/Field";
import Icon from "@corderohq/shared/ui/Icon";
import Select from "@corderohq/shared/ui/Select";
import styles from "./Import.module.css";

interface UploadStepProps {
    /** The accounts that can take an upload. */
    accounts: readonly Account[];
    accountId: string;
    onAccountChange: (accountId: string) => void;
    file: File | null;
    onFileChange: (file: File | null) => void;
    busy: boolean;
    error: unknown;
    onUpload: () => void;
}

/** The first step: the account of the file, and the CSV file. */
export default function UploadStep({
    accounts,
    accountId,
    onAccountChange,
    file,
    onFileChange,
    busy,
    error,
    onUpload,
}: UploadStepProps) {
    const fileId = useId();
    const [dragging, setDragging] = useState(false);

    if (accounts.length === 0) {
        return (
            <p className={styles.hintBlock}>
                No account can take an upload yet. On the Accounts page, add an account and give it a budget role.
            </p>
        );
    }

    return (
        <section aria-label="Upload" className={styles.upload}>
            <Field label="Account">
                <Select size="page" value={accountId} onChange={(e) => onAccountChange(e.target.value)}>
                    <option value="">Choose an account…</option>
                    {accounts.map((a) => (
                        <option key={a.accountId} value={a.accountId}>
                            {a.name}
                        </option>
                    ))}
                </Select>
            </Field>

            <div className={styles.fileField}>
                <span className={typeStyles.label}>CSV file</span>
                <input
                    id={fileId}
                    type="file"
                    accept=".csv,text/csv"
                    className={styles.fileInput}
                    onChange={(e) => onFileChange(e.target.files?.[0] ?? null)}
                />
                <label
                    htmlFor={fileId}
                    className={cx(styles.drop, dragging && styles.dragging)}
                    onDragOver={(e) => {
                        e.preventDefault();
                        setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                        e.preventDefault();
                        setDragging(false);
                        const dropped = e.dataTransfer.files[0];
                        if (dropped) onFileChange(dropped);
                    }}
                >
                    <Icon name="upload" size={20} className={styles.dropIcon} />
                    <span>{file ? file.name : "No file chosen"}</span>
                    <span className={styles.dropHint}>Drop a CSV here, or browse</span>
                </label>
            </div>

            {error !== null && <ErrorNotice error={error} />}

            <div className={styles.uploadButtons}>
                <LinkButton to="/transactions" size="page">
                    Cancel
                </LinkButton>
                <Button
                    variant="primary"
                    size="page"
                    disabled={file === null || accountId === ""}
                    busy={busy}
                    busyLabel="Uploading…"
                    onClick={onUpload}
                >
                    Upload and review
                </Button>
            </div>
        </section>
    );
}
