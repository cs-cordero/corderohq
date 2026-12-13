import { Navigate, useSearchParams, type RouteObject } from "react-router";
import { SIGN_IN_PATH } from "../auth";
import { IS_DEV } from "../dev";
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
import AppShell from "./AppShell";
import CallbackPage from "./CallbackPage";
import RequireAuth from "./RequireAuth";
import SignInPage from "./SignInPage";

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
    { path: SIGN_IN_PATH, element: <SignInPage /> },
    { path: "/callback", element: <CallbackPage /> },
    {
        element: <RequireAuth />,
        children: [
            {
                element: <AppShell />,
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
