import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Outlet, useLocation } from "react-router";
import { useAdmin } from "../admin";
import { CognitoError, getCurrentUserName, isPasskeyCancelled, registerPasskey, signOut } from "@corderohq/shared/auth";
import DevBanner from "../components/DevBanner";
import DevSimulationInfoModal from "../components/DevSimulationInfoModal";
import { readMonthParam } from "../hooks/useMonthParam";
import Icon from "@corderohq/shared/ui/Icon";
import { cx } from "@corderohq/shared/ui/cx";
import SidebarNav from "./SidebarNav";
import ThemeToggle from "./ThemeToggle";
import styles from "./AppShell.module.css";

// The admin override lasts for one page and one month. It goes off when the path or the month changes.
// A change of `?view=` on Allocations keeps it, because the two modes are one page.
function useOverrideReset(): void {
    const { setAdminModeOn } = useAdmin();
    const { pathname, search } = useLocation();
    const month = readMonthParam(new URLSearchParams(search));
    useEffect(() => {
        setAdminModeOn(false);
    }, [pathname, month, setAdminModeOn]);
}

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

export default function AppShell() {
    useOverrideReset();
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
    // Transactions and Import CSV have wide tables, so their main area is wider.
    const wide = useLocation().pathname.startsWith("/transactions");

    return (
        <>
            <DevSimulationInfoModal />
            <DevBanner />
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
                    <img src="/favicon.svg" alt="" className={styles.topBarMark} />
                    <div className={cx(styles.brand, styles.topBarBrand)}>CorderoHQ</div>
                </header>
                <nav
                    id="main-nav"
                    aria-label="Main"
                    className={cx(styles.nav, menuOpen && styles.navOpen)}
                    onClick={onNavClick}
                >
                    <div className={styles.brandRow}>
                        <img src="/favicon.svg" alt="" className={styles.brandMark} />
                        <div className={styles.brand}>CorderoHQ</div>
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
                    <SidebarNav />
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
