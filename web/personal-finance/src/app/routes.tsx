import { Navigate, useSearchParams, type RouteObject } from "react-router";
import { SIGN_IN_PATH } from "@corderohq/shared/auth";
import { IS_DEV } from "@corderohq/shared/dev";
import CallbackPage from "@corderohq/shared/pages/CallbackPage";
import RequireAuth from "@corderohq/shared/pages/RequireAuth";
import SignInPage from "@corderohq/shared/pages/SignInPage";
import { useAdmin } from "../admin";
import AccountsPage from "../features/accounts/AccountsPage";
import AdminPage from "../features/admin/AdminPage";
import AllocationsPage from "../features/allocations/AllocationsPage";
import ImportPage from "../features/import/ImportPage";
import HouseholdPage from "../features/household/HouseholdPage";
import IncomePage from "../features/income/IncomePage";
import NetWorthPage from "../features/networth/NetWorthPage";
import RecordMonthPage from "../features/record-month/RecordMonthPage";
import SummaryPage from "../features/summary/SummaryPage";
import AuditLogPage from "../features/audit-log/AuditLogPage";
import TransactionsPage from "../features/transactions/TransactionsPage";
import FinanceShell from "./FinanceShell";

// The admin provider mounts before the tokens exist. So after a sign-in, it reads the groups again.
function FinanceSignInPage() {
    const { refreshAdminUser } = useAdmin();
    return <SignInPage onSignedIn={refreshAdminUser} />;
}

function FinanceCallbackPage() {
    const { refreshAdminUser } = useAdmin();
    return <CallbackPage onSignedIn={refreshAdminUser} />;
}

// Keep the query of an old path, so that a link with `?month=` still opens that month.
function RedirectWithQuery({ to }: { to: string }) {
    const [params] = useSearchParams();
    const [path, extra] = to.split("?");
    const merged = new URLSearchParams(extra);
    params.forEach((value, key) => merged.set(key, value));
    const query = merged.toString();
    return <Navigate to={query ? `${path}?${query}` : path} replace />;
}

export const ROUTES: RouteObject[] = [
    // The sign-in page and the callback of the Cognito hosted page are outside the app shell.
    { path: SIGN_IN_PATH, element: <FinanceSignInPage /> },
    { path: "/callback", element: <FinanceCallbackPage /> },
    {
        element: <RequireAuth />,
        children: [
            {
                element: <FinanceShell />,
                children: [
                    { index: true, element: <SummaryPage /> },
                    { path: "allocations", element: <AllocationsPage /> },
                    { path: "income", element: <IncomePage /> },
                    { path: "transactions", element: <TransactionsPage /> },
                    { path: "transactions/import", element: <ImportPage /> },
                    { path: "net-worth", element: <NetWorthPage /> },
                    { path: "net-worth/record", element: <RecordMonthPage /> },
                    { path: "accounts", element: <AccountsPage /> },
                    { path: "household", element: <HouseholdPage /> },
                    { path: "audit-log", element: <AuditLogPage /> },
                    { path: "admin", element: <AdminPage /> },
                    // The Markdown library is large, so the notes page loads in its own chunk.
                    {
                        path: "notes",
                        lazy: async () => ({ Component: (await import("../features/notes/NotesPage")).default }),
                    },

                    // The kit gallery, only in dev. It loads in its own chunk.
                    ...(IS_DEV
                        ? [
                              {
                                  path: "kit",
                                  lazy: async () => ({ Component: (await import("../features/kit/KitPage")).default }),
                              },
                          ]
                        : []),

                    // The old paths.
                    { path: "budget", element: <RedirectWithQuery to="/allocations" /> },
                    { path: "categories", element: <RedirectWithQuery to="/allocations?view=arrange" /> },
                    { path: "upload", element: <RedirectWithQuery to="/transactions/import" /> },

                    { path: "*", element: <Navigate to="/" replace /> },
                ],
            },
        ],
    },
];
