import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backendRoot = path.join(frontendRoot, "Backend Engine", "Node Backend");
const backendUrl = process.env.ALGORITHM_B_BACKEND_URL || "http://127.0.0.1:3022";
const mode = process.argv.includes("--start") ? "start" : "dev";
const forwardedArgs = process.argv.slice(2).filter(argument => argument !== "--start");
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

const nativeBuild = spawnSync(process.execPath, [path.join(frontendRoot, "scripts", "build-algorithm-b-native.mjs")], {
  cwd: frontendRoot,
  env: process.env,
  stdio: "inherit",
});
if (nativeBuild.error) throw nativeBuild.error;
if (nativeBuild.status !== 0) process.exit(nativeBuild.status ?? 1);

const backend = start(process.execPath, [path.join(backendRoot, "server.mjs")], backendRoot, "Node.js Algorithm B backend");
console.log(`[${mode}] Waiting for the Node.js Algorithm B backend at ${backendUrl}/health`);

let ready = false;
for (let attempt = 0; attempt < 180 && !shuttingDown; attempt += 1) {
  if (backend.exitCode !== null) break;
  try {
    const response = await fetch(`${backendUrl}/health`, { signal: AbortSignal.timeout(1000), cache: "no-store" });
    const health = await response.json();
    if (response.ok && health.service === "021-algorithm-b-node-backend" && health.ready && health.algorithm === "B") { ready = true; break; }
  } catch {}
  await delay(500);
}

if (!ready) {
  console.error(`[${mode}] Node.js Algorithm B backend did not become GPU-ready within 90 seconds.`);
  stopChildren(1);
} else {
  console.log(`[${mode}] Node.js backend is GPU-ready; starting Next.js.`);
  start(process.execPath, [path.join(frontendRoot, "node_modules", "next", "dist", "bin", "next"), mode, ...forwardedArgs], frontendRoot, "Next.js");
}
