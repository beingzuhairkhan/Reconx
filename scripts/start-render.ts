import { spawn, ChildProcess } from "node:child_process";

const children = new Set<ChildProcess>();
let shuttingDown = false;
let failed = false;
let forceShutdown: NodeJS.Timeout | undefined;
let workerRestartTimer: NodeJS.Timeout | undefined;
let workerRestarts = 0;

function stop(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (workerRestartTimer) clearTimeout(workerRestartTimer);
  for (const child of children) child.kill(signal);
  forceShutdown = setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 20_000);
  forceShutdown.unref();
}

function finishIfStopped() {
  if (!shuttingDown || children.size) return;
  if (forceShutdown) clearTimeout(forceShutdown);
  process.exitCode = failed ? 1 : 0;
}

function start(service: "API" | "Worker") {
  if (shuttingDown) return;
  const entry = service === "API" ? "dist/apps/api/src/main.js" : "dist/apps/worker/src/main.js";
  const child = spawn(process.execPath, [entry], { stdio: "inherit" });
  children.add(child);
  child.on("error", error => {
    console.error(`${service} failed to start: ${error.message}`);
    if (service === "API") {
      failed = true;
      stop("SIGTERM");
    }
  });
  child.on("close", (code, signal) => {
    children.delete(child);
    if (!shuttingDown && service === "API") {
      console.error(`API exited unexpectedly (code=${code}, signal=${signal})`);
      failed = true;
      stop("SIGTERM");
    } else if (!shuttingDown && service === "Worker") {
      if (workerRestarts >= 2) {
        console.error(`Worker stopped after ${workerRestarts} restarts; API remains available`);
      } else {
        const delay = 30_000 * (workerRestarts + 1);
        workerRestarts++;
        console.error(`Worker exited (code=${code}, signal=${signal}); retrying in ${delay / 1000}s`);
        workerRestartTimer = setTimeout(() => start("Worker"), delay);
      }
    }
    finishIfStopped();
  });
}

start("API");
start("Worker");
process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));
