#!/usr/bin/env node
// Development entry point for running the TypeScript sources through npm link.
// Node strips types itself, except under node_modules, so a small loader strips them there. Users
// get the single-file program from `npm run build` instead.
import { register } from "node:module";

register("./ts-loader.mjs", import.meta.url);
await import("./src/main.ts");
