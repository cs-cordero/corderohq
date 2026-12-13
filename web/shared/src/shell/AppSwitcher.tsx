import { useEffect, useId, useRef, useState } from "react";
import { type AppId, switcherApps } from "../apps";
import { getCurrentUserGroups } from "../auth";
import { getConfig } from "../config";
import Icon from "../ui/Icon";
import { cx } from "../ui/cx";
import styles from "./AppSwitcher.module.css";

/**
 * The brand of the shell, as a button that opens the list of the CorderoHQ apps. The list shows the current app and
 * each other app of the stage that the groups of the user open. Each other app is a link to its own site. The shared
 * sign-in of the stage signs the user in there.
 */
export default function AppSwitcher({ current, compact = false }: { current: AppId; compact?: boolean }) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const listId = useId();
    const config = getConfig();
    const apps = switcherApps(current, getCurrentUserGroups(), config.stage, config.appUrls);
    const currentLabel = apps.find((app) => app.current)?.label ?? "";

    // While the list is open, a click outside the switcher or Escape closes it.
    useEffect(() => {
        if (!open) return;
        const onPointer = (event: PointerEvent) => {
            if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("pointerdown", onPointer);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("pointerdown", onPointer);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    return (
        <div ref={root} className={styles.switcher}>
            <button
                type="button"
                className={cx(styles.button, compact && styles.compact)}
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-label={`CorderoHQ apps, current: ${currentLabel}`}
                onClick={() => setOpen((value) => !value)}
            >
                <img src="/favicon.svg" alt="" className={styles.mark} />
                <span className={styles.brand}>CorderoHQ</span>
                <Icon name="chevronDown" size={12} className={styles.chevron} />
            </button>
            {open && (
                <ul id={listId} className={styles.list} aria-label="CorderoHQ apps">
                    {apps.map((app) => (
                        <li key={app.id}>
                            <a
                                href={app.url}
                                className={cx(styles.item, app.current && styles.currentItem)}
                                aria-current={app.current ? "page" : undefined}
                                onClick={() => setOpen(false)}
                            >
                                <span className={styles.check} aria-hidden="true">
                                    {app.current && <Icon name="check" size={14} />}
                                </span>
                                <span className={styles.icon} aria-hidden="true">
                                    {app.icon}
                                </span>
                                {app.label}
                            </a>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
