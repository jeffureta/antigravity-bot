import { spawn } from "node:child_process";

const children = [
  spawn("npm", ["--workspace=server", "run", "dev"], { stdio: "inherit" }),
  spawn("npm", ["--workspace=web", "run", "dev"], { stdio: "inherit" }),
];

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
