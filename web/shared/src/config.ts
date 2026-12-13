import { APP_IDS, type AppId } from "./apps";

interface AppConfig {
    readonly cognitoDomain: string;
    /** The AWS region of the user pool. The sign-in page calls the Cognito API in this region. */
    readonly cognitoRegion: string;
    readonly clientId: string;
    readonly stage: string;
    /** The URL of each app of the stage, for the app switcher. An app with no URL does not show there. */
    readonly appUrls: Readonly<Partial<Record<AppId, string>>>;
    readonly appUrl: string;
    readonly callbackPath: string;
    readonly logoutPath: string;
}

let _config: AppConfig | null = null;

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function requireString(obj: Record<string, unknown>, field: string): string {
    const value = obj[field];
    if (typeof value !== "string") {
        throw new Error(`config.json: '${field}' must be a string, got ${typeof value}`);
    }
    return value;
}

function readAppUrls(json: Record<string, unknown>): Partial<Record<AppId, string>> {
    const value = json.appUrls;
    if (!isObject(value)) throw new Error("config.json: 'appUrls' must be an object");
    const urls: Partial<Record<AppId, string>> = {};
    for (const id of APP_IDS) {
        const url = value[id];
        if (typeof url === "string" && url) urls[id] = url;
    }
    return urls;
}

export async function loadConfig(): Promise<AppConfig> {
    if (_config) return _config;

    const resp = await fetch("/config.json");
    if (!resp.ok) {
        throw new Error(`Failed to load config.json: ${resp.status}`);
    }
    const json: unknown = await resp.json();
    if (!isObject(json)) {
        throw new Error("config.json: expected an object");
    }

    _config = Object.freeze({
        cognitoDomain: requireString(json, "cognitoDomain"),
        cognitoRegion: requireString(json, "cognitoRegion"),
        clientId: requireString(json, "clientId"),
        stage: requireString(json, "stage"),
        appUrls: Object.freeze(readAppUrls(json)),
        appUrl: window.location.origin,
        callbackPath: "/callback",
        logoutPath: "/",
    });
    return _config;
}

export function getConfig(): AppConfig {
    if (!_config) throw new Error("Config not loaded — call loadConfig() first");
    return _config;
}
