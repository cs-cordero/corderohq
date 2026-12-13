import { describe, expect, it } from "vitest";
import { canOpenApp, switcherApps } from "./apps";

const URLS = { "personal-finance": "https://dev.finance.example.com", hsa: "https://dev.hsa.example.com" };

describe("canOpenApp", () => {
    it("opens every app of the stage with all-access", () => {
        expect(canOpenApp("hsa", ["all-access-dev"], "dev")).toBe(true);
        expect(canOpenApp("personal-finance", ["all-access-dev"], "dev")).toBe(true);
    });

    it("opens one app with the group of that app", () => {
        expect(canOpenApp("hsa", ["hsa-dev"], "dev")).toBe(true);
        expect(canOpenApp("personal-finance", ["hsa-dev"], "dev")).toBe(false);
    });

    it("never opens an app with the group of another stage", () => {
        expect(canOpenApp("hsa", ["all-access-prod", "hsa-prod"], "dev")).toBe(false);
    });
});

describe("switcherApps", () => {
    it("lists the apps in the fixed order, and the current app links to its home page", () => {
        const apps = switcherApps("hsa", ["all-access-dev"], "dev", URLS);

        expect(apps.map((app) => [app.id, app.url, app.current])).toEqual([
            ["personal-finance", "https://dev.finance.example.com", false],
            ["hsa", "/", true],
        ]);
    });

    it("leaves out an app that the user cannot open", () => {
        const apps = switcherApps("personal-finance", ["personal-finance-dev"], "dev", URLS);

        expect(apps.map((app) => app.id)).toEqual(["personal-finance"]);
    });

    it("leaves out an app with no URL", () => {
        const apps = switcherApps("personal-finance", ["all-access-dev"], "dev", {});

        expect(apps.map((app) => app.id)).toEqual(["personal-finance"]);
    });
});
