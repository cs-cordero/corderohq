/** The apps of CorderoHQ. Each one is a separate site. The id is also the name of its Cognito group. */
export type AppId = "personal-finance" | "hsa";

export interface AppInfo {
    id: AppId;
    label: string;
    icon: string;
}

// The order of the app switcher.
export const APPS: readonly AppInfo[] = [
    { id: "personal-finance", label: "Finance", icon: "📈" },
    { id: "hsa", label: "HSA Receipts", icon: "🗂️" },
];

export const APP_IDS: readonly AppId[] = APPS.map((app) => app.id);

/**
 * True if the groups open the app on the stage: `all-access-{stage}` opens every app, and `{app}-{stage}` opens one
 * app. The API checks the same rule. This copy only decides what the app switcher shows.
 */
export function canOpenApp(id: AppId, groups: readonly string[], stage: string): boolean {
    return groups.includes(`all-access-${stage}`) || groups.includes(`${id}-${stage}`);
}

export interface SwitcherApp extends AppInfo {
    url: string;
    current: boolean;
}

/**
 * The apps of the app switcher: the current app, and each other app that the user can open and that has a URL. The
 * link of the current app goes to its home page.
 */
export function switcherApps(
    current: AppId,
    groups: readonly string[],
    stage: string,
    urls: Readonly<Partial<Record<AppId, string>>>,
): SwitcherApp[] {
    return APPS.flatMap((app): SwitcherApp[] => {
        if (app.id === current) return [{ ...app, url: "/", current: true }];
        const url = urls[app.id];
        return url && canOpenApp(app.id, groups, stage) ? [{ ...app, url, current: false }] : [];
    });
}
