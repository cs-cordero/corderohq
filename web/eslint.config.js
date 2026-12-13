import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
    // hsa/ holds the old static HSA site until the React app replaces it.
    { ignores: ["**/dist", "hsa", "hsa-placeholder", "root"] },
    {
        files: ["**/*.{ts,tsx}"],
        extends: [js.configs.recommended, tseslint.configs.recommended, reactHooks.configs.flat.recommended],
        languageOptions: {
            ecmaVersion: 2022,
            globals: globals.browser,
        },
    },
);
