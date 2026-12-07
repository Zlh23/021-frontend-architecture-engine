import { spawnSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backendRoot = path.join(frontendRoot, "Backend Engine");
const target = path.join(backendRoot, "target", "release");
const output = path.join(backendRoot, "native");
const command = spawnSync("cargo", ["build", "--release", "--lib", "--manifest-path", path.join(backendRoot, "Cargo.toml")], {
  cwd: backendRoot,
  env: process.env,
  stdio: "inherit",
});
if (command.error) throw command.error;
if (command.status !== 0) process.exit(command.status ?? 1);

const libraryName = process.platform === "win32"
  ? "algorithm_b_backend_native.dll"
  : process.platform === "darwin"
    ? "libalgorithm_b_backend_native.dylib"
    : "libalgorithm_b_backend_native.so";
const library = path.join(target, libraryName);
const addon = path.join(output, "algorithm_b_backend_native.node");
await mkdir(output, { recursive: true });
await copyFile(library, addon);
process.stdout.write(`[backend] built native Algorithm B engine: ${addon}\n`);
