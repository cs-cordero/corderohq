import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Outlet } from "react-router";
import type { AppId } from "../apps";
import { CognitoError, getCurrentUserName, isPasskeyCancelled, registerPasskey, signOut } from "../auth";
import Icon from "../ui/Icon";
import { cx } from "../ui/cx";
import AppSwitcher from "./AppSwitcher";
import SidebarNav, { type NavSection } from "./SidebarNav";
import ThemeToggle from "./ThemeToggle";
import styles from "./AppShell.module.css";

// The width at and below which the sidebar becomes a drawer. AppShell.module.css uses the same value.
const _NARROW_QUERY = "(max-width: 760px)";

// While the drawer is open: Escape closes it, the page under it does not scroll, and the focus goes to the
// close button. When the window becomes wide, the drawer closes, because the sidebar shows again.
function useDrawer(open: boolean, close: () => void) {
    const closeButton = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open) return;
        closeButton.current?.focus();
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") close();
        };
        const narrow = window.matchMedia(_NARROW_QUERY);
        const onWidth = () => {
            if (!narrow.matches) close();
        };
        const overflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        document.addEventListener("keydown", onKey);
        narrow.addEventListener("change", onWidth);
        return () => {
            document.body.style.overflow = overflow;
            document.removeEventListener("keydown", onKey);
            narrow.removeEventListener("change", onWidth);
        };
    }, [open, close]);
    return closeButton;
}

interface AppShellProps {
    /** The app of this site. The app switcher marks it as the current app. */
    appId: AppId;
    /** The links of the sidebar. */
    sections: readonly NavSection[];
    /** The parts above the shell, such as a dev banner. */
    before?: ReactNode;
    /** True for a page with a wide table. The main area is then wider. */
    wide?: boolean;
}

/**
 * The shell of every CorderoHQ app: the sidebar with the app switcher, the links, and the account buttons, and the
 * main area with the page. On a narrow screen a top bar replaces the sidebar, and its button opens the sidebar as a
 * drawer.
 */
export default function AppShell({ appId, sections, before, wide = false }: AppShellProps) {
    const [menuOpen, setMenuOpen] = useState(false);
    // The result of the last "Add a passkey" click. Empty when there is nothing to show.
    const [passkeyStatus, setPasskeyStatus] = useState("");
    const [addingPasskey, setAddingPasskey] = useState(false);
    const menuButton = useRef<HTMLButtonElement>(null);
    // Close the drawer and give the focus back to the button that opened it.
    const closeMenu = useCallback(() => {
        setMenuOpen(false);
        menuButton.current?.focus();
    }, []);
    const closeButton = useDrawer(menuOpen, closeMenu);
    // A click on a link in the drawer goes to a new page, so the drawer closes.
    const onNavClick = (event: MouseEvent<HTMLElement>) => {
        if (menuOpen && event.target instanceof Element && event.target.closest("a")) setMenuOpen(false);
    };
    const userName = getCurrentUserName();

    const addPasskey = async () => {
        if (addingPasskey) return;
        setAddingPasskey(true);
        setPasskeyStatus("");
        try {
            await registerPasskey();
            setPasskeyStatus("Passkey saved.");
        } catch (error) {
            if (isPasskeyCancelled(error)) return;
            const reason = error instanceof CognitoError ? error.message : "Couldn’t reach the sign-in service.";
            setPasskeyStatus(`Passkey not saved: ${reason}`);
        } finally {
            setAddingPasskey(false);
        }
    };

    return (
        <>
            {before}
            <div className={styles.app}>
                {/* The top bar shows only on a narrow screen. Its button opens the sidebar as a drawer. */}
                <header className={styles.topBar}>
                    <button
                        ref={menuButton}
                        type="button"
                        className={styles.menuButton}
                        aria-label="Open menu"
                        aria-expanded={menuOpen}
                        aria-controls="main-nav"
                        onClick={() => setMenuOpen(true)}
                    >
                        <Icon name="menu" size={22} />
                    </button>
                    <AppSwitcher current={appId} compact />
                </header>
                <nav
                    id="main-nav"
                    aria-label="Main"
                    className={cx(styles.nav, menuOpen && styles.navOpen)}
                    onClick={onNavClick}
                >
                    <div className={styles.brandRow}>
                        <AppSwitcher current={appId} />
                        <button
                            ref={closeButton}
                            type="button"
                            className={styles.navClose}
                            aria-label="Close menu"
                            onClick={closeMenu}
                        >
                            <Icon name="close" size={18} />
                        </button>
                    </div>
                    <SidebarNav sections={sections} />
                    <div className={styles.navFoot}>
                        {userName && <div className={styles.signedIn}>Signed in · {userName}</div>}
                        <ThemeToggle />
                        <button
                            type="button"
                            className={styles.footButton}
                            disabled={addingPasskey}
                            onClick={() => void addPasskey()}
                        >
                            <span>{addingPasskey ? "Adding a passkey…" : "Add a passkey"}</span>
                        </button>
                        {passkeyStatus && (
                            <div role="status" className={styles.signedIn}>
                                {passkeyStatus}
                            </div>
                        )}
                        <button type="button" className={styles.footButton} onClick={() => void signOut()}>
                            <span>Sign out</span>
                            <Icon name="arrowFromBar" size={12} />
                        </button>
                    </div>
                </nav>
                {menuOpen && (
                    <button
                        type="button"
                        className={styles.backdrop}
                        aria-label="Close menu"
                        tabIndex={-1}
                        onClick={closeMenu}
                    />
                )}
                <main className={styles.main} inert={menuOpen}>
                    <div className={cx(styles.content, wide && styles.wide)}>
                        <Outlet />
                    </div>
                </main>
            </div>
        </>
    );
}
