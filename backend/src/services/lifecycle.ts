/**
 * Graceful shutdown and last-resort process handlers. Config-free so unit tests can load it from dist/.
 *
 * Shutdown order (SIGINT, SIGTERM, a fatal error, or a failed listen):
 *  1. start a hard fallback timer (default 10 s) that force-exits, so a hung step can never wedge systemd / PM2 / WinSW;
 *  2. stop scheduled work (NAS backup scheduler, temp-file sweep): synchronous timer cancellation;
 *  3. stop accepting connections (`server.close`), drop idle keep-alive sockets at once, give in-flight requests a
 *     short drain window, then cut whatever is still open;
 *  4. run the "after close" tasks (disconnect Prisma) one by one: each is attempted even if the previous failed;
 *  5. exit with the requested code (0 for signals, 1 for fatal errors and for the forced fallback).
 * Calling it again while it runs is a no-op that returns the same promise.
 */
import type { Server } from "node:http";
import { formatError } from "./safeLog.js";

export interface NamedTask {
  name: string;
  run: () => void | Promise<void>;
}

export interface ShutdownOptions {
  /** The HTTP server (only the methods used here, so tests can pass a stub). */
  server: Pick<Server, "close" | "closeIdleConnections" | "closeAllConnections" | "listening">;
  /** Scheduled-work cancellations, run first. */
  stopTasks?: NamedTask[];
  /** Run after the server is closed, e.g. `prisma.$disconnect()`. */
  afterClose?: NamedTask[];
  /** Whole-shutdown fallback. Default 10 s. */
  hardTimeoutMs?: number;
  /** How long in-flight requests may finish before their sockets are cut. Default 5 s. */
  drainTimeoutMs?: number;
  exit?: (code: number) => void;
  log?: (message: string) => void;
}

export type Shutdown = (reason: string, exitCode?: number) => Promise<void>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

async function runTask(task: NamedTask, log: (message: string) => void): Promise<void> {
  try {
    await task.run();
  } catch (err) {
    log(`[shutdown] "${task.name}" failed: ${formatError(err)}`);
  }
}

export function createShutdown(options: ShutdownOptions): Shutdown {
  const {
    server,
    stopTasks = [],
    afterClose = [],
    hardTimeoutMs = 10_000,
    drainTimeoutMs = 5_000,
    exit = (code: number) => process.exit(code),
    log = (message: string) => console.error(message),
  } = options;
  let running: Promise<void> | null = null;

  return (reason, exitCode = 0) => {
    if (running) {
      log(`[shutdown] already in progress; ignoring "${reason}".`);
      return running;
    }
    log(`[shutdown] ${reason}: shutting down.`);

    const hardTimer = setTimeout(() => {
      log(`[shutdown] did not finish within ${hardTimeoutMs} ms: forcing exit.`);
      exit(1);
    }, hardTimeoutMs);
    hardTimer.unref();

    running = (async () => {
      for (const task of stopTasks) await runTask(task, log);

      // Stop accepting new connections; resolves once the last connection has ended.
      let closed = false;
      const closedPromise = new Promise<void>((resolve) => {
        if (!server.listening) {
          closed = true;
          resolve();
          return;
        }
        try {
          server.close(() => {
            closed = true;
            resolve();
          });
        } catch {
          closed = true; // already closed
          resolve();
        }
      });
      // Idle keep-alive sockets would otherwise hold close() open until their timeout.
      const dropIdle = setInterval(() => server.closeIdleConnections(), 200);
      dropIdle.unref();
      server.closeIdleConnections();
      await Promise.race([closedPromise, sleep(drainTimeoutMs)]);
      if (!closed) {
        log("[shutdown] in-flight requests did not finish in time: closing their connections.");
        server.closeAllConnections();
        await Promise.race([closedPromise, sleep(1_000)]);
      }
      clearInterval(dropIdle);

      for (const task of afterClose) await runTask(task, log);
    })()
      .catch((err: unknown) => {
        log(`[shutdown] unexpected error: ${formatError(err)}`);
        exitCode = 1;
      })
      .finally(() => {
        clearTimeout(hardTimer);
        exit(exitCode);
      });
    return running;
  };
}

/** The minimal slice of `process` that `installProcessHandlers` uses (so tests can pass an EventEmitter). */
export interface ProcessLike {
  on(event: string, listener: (...args: any[]) => void): unknown;
}

/**
 * Wires signals and the process-level safety nets to `shutdown`:
 *  - SIGINT / SIGTERM: clean exit (code 0);
 *  - unhandledRejection / uncaughtException: log a secret-free summary, then a clean shutdown with code 1. Continuing
 *    after an uncaught exception would leave the process in an undefined state, so the supervisor restarts it.
 */
export function installProcessHandlers(
  shutdown: Shutdown,
  proc: ProcessLike = process,
  log: (message: string) => void = (message) => console.error(message),
): void {
  proc.on("SIGINT", () => void shutdown("SIGINT received"));
  proc.on("SIGTERM", () => void shutdown("SIGTERM received"));
  proc.on("unhandledRejection", (reason: unknown) => {
    log(`[fatal] unhandled promise rejection: ${formatError(reason)}`);
    void shutdown("unhandled rejection", 1);
  });
  proc.on("uncaughtException", (err: unknown, origin?: unknown) => {
    log(`[fatal] uncaught exception${typeof origin === "string" ? ` (${origin})` : ""}: ${formatError(err)}`);
    void shutdown("uncaught exception", 1);
  });
}
