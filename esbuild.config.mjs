import esbuild from "esbuild";
import process from "node:process";
import { builtinModules as builtins } from "node:module";

const production = process.argv[2] === "production";

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  // Obsidian provides these; bundling them would break at runtime.
  external: ["obsidian", "electron", ...builtins, ...builtins.map((m) => `node:${m}`)],
  // replaces rmapi-js's global fetch, which CORS blocks in the renderer
  inject: ["src/remarkable/fetch.ts"],
  // jszip polyfills that the Obsidian review flags (script injection, new Function); jszip's
  // browser build ships them pre-bundled, so take its unbundled lib/ to let the stubs apply
  alias: { jszip: "./node_modules/jszip/lib/index.js", lie: "./src/shims/lie.cjs", setimmediate: "./src/shims/setimmediate.cjs" },
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  treeShaking: true,
  minify: production,
  outfile: "main.js",
  platform: "browser",
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
