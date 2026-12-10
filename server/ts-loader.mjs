// Module loader hook: strips TypeScript types from .ts files, including under node_modules.
import { stripTypeScriptTypes } from "node:module";

// stripTypeScriptTypes warns that it is experimental on every start; stderr is the user's log.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (String(warning).includes("stripTypeScriptTypes")) return;
  emitWarning.call(process, warning, ...rest);
};

export async function load(url, context, nextLoad) {
  if (!url.startsWith("file:") || !url.endsWith(".ts")) return nextLoad(url, context);
  const { source } = await nextLoad(url, { ...context, format: "module" });
  return { format: "module", source: stripTypeScriptTypes(String(source)), shortCircuit: true };
}
