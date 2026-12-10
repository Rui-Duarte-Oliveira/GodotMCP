// The esbuild step shared by the program build and the notices: server/src/main.ts and every npm
// dependency in one CommonJS file (Node 24's single executable applications run only CommonJS).
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";

const root = resolve(import.meta.dirname, "..");

// koffi's index.js requires its native file per platform from node_modules. The program has no
// node_modules: it carries koffi.node in its payload and loads it from there (server/src/assets.ts).
const koffiNative = {
  name: "koffi-native",
  setup(build) {
    build.onResolve({ filter: /koffi\.node$/ }, () => ({ path: "koffi.node", namespace: "koffi-native" }));
    build.onLoad({ filter: /.*/, namespace: "koffi-native" }, () => ({
      contents: `module.exports = require(${JSON.stringify(join(root, "server", "src", "assets.ts"))}).loadKoffiNative();`,
      resolveDir: root,
      loader: "js",
    }));
  },
};

/** Returns the bundle's code and esbuild's metafile (which files went in). */
export async function bundleServer(payloadHash) {
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [join(root, "server", "src", "main.ts")],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    minify: true,
    // The shipped THIRD_PARTY_NOTICES.md carries the full license texts instead.
    legalComments: "none",
    // ws requires these inside `try` and works without them.
    external: ["bufferutil", "utf-8-validate"],
    // assets.ts reads import.meta.dirname only when running from source, never in the program.
    define: { __PAYLOAD_HASH__: JSON.stringify(payloadHash), "import.meta.dirname": "undefined" },
    plugins: [koffiNative],
    logLevel: "warning",
  });
  // A hashbang inside the single executable's script is a syntax error.
  return { code: result.outputFiles[0].text.replace(/^#!.*\n/, ""), metafile: result.metafile };
}
