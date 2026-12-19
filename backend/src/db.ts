import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";
import { config } from "./config.js";

/**
 * Pool limits so a stuck or restarting PostgreSQL turns into fast 500s instead of requests that hang forever
 * (node-postgres waits indefinitely by default):
 *  - connectionTimeoutMillis: give up waiting for a free connection / a connect after 10 s;
 *  - idleTimeoutMillis: close idle connections after 30 s so a PostgreSQL restart leaves no dead sockets behind;
 *  - statement_timeout: the server cancels any single statement running longer than 60 s;
 *  - keepAlive: detect half-dead TCP connections.
 * Idle-connection errors are handled inside the Prisma adapter (they never become an uncaught exception).
 */
const adapter = new PrismaPg({
  connectionString: config.databaseUrl,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  statement_timeout: 60_000,
  keepAlive: true,
});

export const prisma = new PrismaClient({ adapter });
