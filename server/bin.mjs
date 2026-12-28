#!/usr/bin/env node
// Node skips type stripping under node_modules, including global npm and npx installs.
import { register } from "node:module";

register("./ts-loader.mjs", import.meta.url);
await import("./src/main.ts");
