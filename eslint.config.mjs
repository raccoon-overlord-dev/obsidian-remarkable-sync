import obsidianmd from "eslint-plugin-obsidianmd";

// The recommended set has one unscoped block carrying type-aware rules, which ESLint then tries to
// apply to package.json and the esbuild config. Scope any unscoped block to our TypeScript sources;
// blocks that already declare `files` (the manifest and license checks) are left alone.
const recommended = obsidianmd.configs.recommended.map((c) =>
  c.files ? c : { ...c, files: ["src/**/*.ts"] },
);

export default [
  { ignores: ["main.js", "node_modules/**"] },
  ...recommended,
  {
    files: ["src/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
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
];
