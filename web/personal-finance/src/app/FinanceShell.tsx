import { useEffect } from "react";
import { useLocation } from "react-router";
import { IS_DEV } from "@corderohq/shared/dev";
import AppShell from "@corderohq/shared/shell/AppShell";
import type { NavSection } from "@corderohq/shared/shell/SidebarNav";
import { useAdmin } from "../admin";
import DevBanner from "../components/DevBanner";
import DevSimulationInfoModal from "../components/DevSimulationInfoModal";
import { readMonthParam } from "../hooks/useMonthParam";

interface FinanceNavItem {
    label: string;
    to: string;
    // True for Summary, Allocations, and Income. A link between two of these pages keeps the month.
    keepsMonth?: boolean;
    // True when only an exact path match makes the item active.
    end?: boolean;
    adminOnly?: boolean;
    devOnly?: boolean;
}

interface FinanceNavSection {
    title?: string;
    items: FinanceNavItem[];
}

const _SECTIONS: FinanceNavSection[] = [
    {
        title: "Budget",
        items: [
            { label: "Summary", to: "/", keepsMonth: true, end: true },
            { label: "Allocations", to: "/allocations", keepsMonth: true },
            { label: "Income", to: "/income", keepsMonth: true },
            // Also active on /transactions/import.
            { label: "Transactions", to: "/transactions" },
            { label: "Notes", to: "/notes" },
        ],
    },
    {
        items: [
            // Also active on /net-worth/record.
            { label: "Net Worth", to: "/net-worth" },
            { label: "Accounts", to: "/accounts" },
        ],
    },
    {
        title: "System",
        items: [
            { label: "Household", to: "/household" },
            { label: "Audit log", to: "/audit-log" },
            { label: "Admin", to: "/admin", adminOnly: true },
            { label: "UI kit", to: "/kit", devOnly: true },
        ],
    },
];

const _MONTH_PAGES = new Set(
    _SECTIONS
        .flatMap((s) => s.items)
        .filter((i) => i.keepsMonth)
        .map((i) => i.to),
);

// The sidebar links for this user: no admin link for a user who is not an admin, and the month kept on the pages
// that show a month.
function useNavSections(): NavSection[] {
    const { isAdminUser } = useAdmin();
    const location = useLocation();
    const month = _MONTH_PAGES.has(location.pathname) ? readMonthParam(new URLSearchParams(location.search)) : null;
    return _SECTIONS.map((section) => ({
        title: section.title,
        items: section.items
            .filter((item) => (!item.adminOnly || isAdminUser) && (!item.devOnly || IS_DEV))
            .map((item) => ({
                label: item.label,
                to: item.keepsMonth && month ? `${item.to}?month=${month}` : item.to,
                end: item.end,
            })),
    }));
}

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

/** The shell of the finance app: the shared shell with the finance links and the dev tools. */
export default function FinanceShell() {
    useOverrideReset();
    const sections = useNavSections();
    // Transactions and Import CSV have wide tables, so their main area is wider.
    const wide = useLocation().pathname.startsWith("/transactions");
    return (
        <AppShell
            appId="personal-finance"
            sections={sections}
            wide={wide}
            before={
                <>
                    <DevSimulationInfoModal />
                    <DevBanner />
                </>
            }
        />
    );
}
