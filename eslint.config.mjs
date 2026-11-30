import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  // build output and Node build scripts are not plugin code
  globalIgnores(["node_modules", "main.js", "esbuild.config.mjs", "scripts", "src/shims"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: ["eslint.config.*"] } },
    },
    rules: {
      // "reMarkable" is the vendor's own spelling of its brand; the rule reads the capital M as a
      // sentence-case violation and would have us write "Remarkable", which is wrong.
      "obsidianmd/ui/sentence-case": "off",
    },
  },
  {
    // tests run in node, never in an Obsidian window, so the popout-window timer rule is moot
    files: ["src/**/*.test.ts"],
    rules: { "obsidianmd/prefer-window-timers": "off" },
  },
]);
