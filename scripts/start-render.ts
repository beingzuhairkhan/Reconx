import { spawn, ChildProcess } from "node:child_process";

const services = [
  { name: "API", entry: "dist/apps/api/src/main.js" },
  { name: "Worker", entry: "dist/apps/worker/src/main.js" },
];
const children: ChildProcess[] = [];
const closed = new Set<ChildProcess>();
let shuttingDown = false;
let failed = false;
let forceShutdown: NodeJS.Timeout | undefined;

function stop(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill(signal);
  forceShutdown = setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 20_000);
  forceShutdown.unref();
}

function finishIfStopped() {
  if (closed.size !== children.length) return;
  if (forceShutdown) clearTimeout(forceShutdown);
  process.exitCode = failed ? 1 : 0;
}

for (const service of services) {
  const child = spawn(process.execPath, [service.entry], { stdio: "inherit" });
  children.push(child);
  child.on("error", error => {
    console.error(`${service.name} failed to start: ${error.message}`);
    failed = true;
    stop("SIGTERM");
  });
  child.on("close", (code, signal) => {
    closed.add(child);
    if (!shuttingDown) {
      console.error(`${service.name} exited unexpectedly (code=${code}, signal=${signal})`);
      failed = true;
      stop("SIGTERM");
    }
    finishIfStopped();
  });
}

process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));
