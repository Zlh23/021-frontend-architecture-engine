import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backendRoot = path.join(frontendRoot, "Backend Engine");
const backendUrl = process.env.ALGORITHM_B_BACKEND_URL || "http://127.0.0.1:3022";
const forwardedArgs = process.argv.slice(2);
const children = new Set();
let shuttingDown = false;

function start(command, args, cwd, label) {
  const child = spawn(command, args, { cwd, env: process.env, stdio: "inherit" });
  children.add(child);
  child.once("exit", (code, signal) => {
    children.delete(child);
    if (!shuttingDown) {
      console.error(`[dev] ${label} exited (${signal || code}); stopping the other process.`);
      stopChildren(code ?? 1);
    }
  });
  return child;
}

function stopChildren(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill("SIGTERM");
  const timer = setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
    process.exit(exitCode);
  }, 3000);
  timer.unref();
}

process.once("SIGINT", () => stopChildren(130));
process.once("SIGTERM", () => stopChildren(143));

const backend = start("cargo", ["run", "--manifest-path", path.join(backendRoot, "Cargo.toml")], backendRoot, "Rust Algorithm B backend");
console.log(`[dev] Waiting for the Rust Algorithm B backend at ${backendUrl}/health`);

let ready = false;
for (let attempt = 0; attempt < 180 && !shuttingDown; attempt += 1) {
  if (backend.exitCode !== null) break;
  try {
    const response = await fetch(`${backendUrl}/health`, { signal: AbortSignal.timeout(1000), cache: "no-store" });
    const health = await response.json();
    if (response.ok && health.ready && health.algorithm === "B") { ready = true; break; }
  } catch {}
  await delay(500);
}

if (!ready) {
  console.error("[dev] Rust Algorithm B backend did not become GPU-ready within 90 seconds.");
  stopChildren(1);
} else {
  console.log("[dev] Rust backend is GPU-ready; starting Next.js.");
  start("node", [path.join(frontendRoot, "node_modules", "next", "dist", "bin", "next"), "dev", ...forwardedArgs], frontendRoot, "Next.js");
}
