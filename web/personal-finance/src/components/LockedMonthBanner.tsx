import { useAdmin } from "../admin";
import { editability } from "../editability";
import Icon from "@corderohq/shared/ui/Icon";
import styles from "./LockedMonthBanner.module.css";

const DEFAULT_OVERRIDE_MESSAGE = "Admin override is on. Changes to this locked month are recorded in the audit log.";

interface LockedMonthBannerProps {
    month: string;
    /** The text for a locked month. Copy it from the `lockMsg` of the mockup of the page. */
    message: string;
    /** The text while the admin override is on. */
    overrideMessage?: string;
}

/**
 * The banner of a locked month. An admin user also sees the "Use admin override" button. The banner
 * shows nothing for a month that is not locked.
 */
export default function LockedMonthBanner({
    month,
    message,
    overrideMessage = DEFAULT_OVERRIDE_MESSAGE,
}: LockedMonthBannerProps) {
    const { isAdminUser, adminModeOn, setAdminModeOn } = useAdmin();
    if (editability(month) !== "LOCKED") return null;

    const overrideOn = isAdminUser && adminModeOn;
    return (
        <section aria-label="Locked month" className={styles.banner}>
            <div className={styles.message}>
                <Icon name="lock" />
                <span>{overrideOn ? overrideMessage : message}</span>
            </div>
            {isAdminUser && (
                <button
                    type="button"
                    aria-pressed={overrideOn}
                    onClick={() => setAdminModeOn(!adminModeOn)}
                    className={styles.override}
                >
                    {overrideOn ? "Override on" : "Use admin override"}
                </button>
            )}
        </section>
    );
}
