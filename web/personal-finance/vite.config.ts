import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function readDevConfig(): { apiOrigin?: string } {
    try {
        return JSON.parse(readFileSync("config.dev.json", "utf-8")) as { apiOrigin?: string };
    } catch {
        return {};
    }
}

const apiOrigin = readDevConfig().apiOrigin;

export default defineConfig({
    resolve: {
        // The shared code is TypeScript source in web/shared/src. Vite compiles it as a part of this app.
        // tsconfig.app.json has the same path for the type checker.
        alias: {
            "@corderohq/shared": fileURLToPath(new URL("../shared/src", import.meta.url)),
        },
    },
    plugins: [
        react(),
        {
            // Serves personal-finance/config.dev.json at /config.json during `npm run dev`. The file
            // lives outside public/ so `vite build` never copies it into dist/, which means
            // dev values can't accidentally ship to S3. In prod, CDK's BucketDeployment
            // writes the real config.json via Source.jsonData.
            name: "serve-dev-config",
            configureServer(server) {
                server.middlewares.use("/config.json", (req, res, next) => {
                    if (req.method !== "GET") return next();
                    try {
                        const content = readFileSync("config.dev.json", "utf-8");
                        res.setHeader("Content-Type", "application/json");
                        res.end(content);
                    } catch {
                        res.statusCode = 404;
                        res.setHeader("Content-Type", "text/plain");
                        res.end("config.dev.json not found in personal-finance/");
                    }
                });
            },
        },
    ],
    server: {
        port: 5174,
        // Fail loudly if 5174 is taken instead of drifting to 5175+. The dev Cognito
        // app client only whitelists http://localhost:5174/callback, so any other port
        // breaks the OAuth redirect with an invalid_request error.
        strictPort: true,
        proxy: {
            // auth.ts POSTs /oauth2/token and api.ts hits /api/* as relative URLs because
            // CloudFront proxies these to Cognito / API Gateway in prod. Mirror that here so
            // login + API calls work in dev.
            "/oauth2": {
                target: "https://auth.corderohq.com",
                changeOrigin: true,
            },
            ...(apiOrigin && apiOrigin !== "FILL_ME_IN"
                ? {
                      "/api": {
                          target: apiOrigin,
                          changeOrigin: true,
                      },
                  }
                : {}),
        },
    },
});
