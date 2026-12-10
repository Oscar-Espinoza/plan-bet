/**
 * Fast local CI gate: sync SvelteKit types once, run format/lint/typecheck/build
 * in parallel, then enforce JS bundle budgets and print CHECK OK <sha>.
 */
import { spawn } from "node:child_process";

/**
 * @param {string} label
 * @param {string} cmd
 * @param {string[]} args
 * @returns {Promise<{ label: string, code: number, output: string }>}
 */
function run(label, cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("close", (code) => {
      resolve({ label, code: code ?? 1, output });
    });
  });
}

async function runOrExit(label, cmd, args) {
  const result = await run(label, cmd, args);
  if (result.code !== 0) {
    process.stderr.write(`=== ${label} failed ===\n${result.output}\n`);
    process.exit(result.code);
  }
  return result;
}

await runOrExit("svelte-kit sync", "pnpm", ["exec", "svelte-kit", "sync"]);

const parallel = await Promise.all([
  run("format:check", "pnpm", ["format:check"]),
  run("lint", "pnpm", ["lint"]),
  run("svelte-check", "pnpm", [
    "exec",
    "svelte-check",
    "--tsconfig",
    "./tsconfig.json",
  ]),
  run("build", "pnpm", ["build"]),
]);

const failed = parallel.filter((r) => r.code !== 0);
if (failed.length > 0) {
  for (const r of failed) {
    process.stderr.write(`=== ${r.label} failed ===\n${r.output}\n`);
  }
  process.exit(1);
}

const budget = await runOrExit("budget", "node", ["scripts/budget.mjs"]);
process.stdout.write(budget.output);
const ok = await runOrExit("check-ok", "node", ["scripts/check-ok.mjs"]);
process.stdout.write(ok.output);
