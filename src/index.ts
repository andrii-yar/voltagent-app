import "dotenv/config";
import { VoltAgent, VoltOpsClient, Agent, Memory } from "@voltagent/core";
import { LibSQLMemoryAdapter } from "@voltagent/libsql";
import { createPinoLogger } from "@voltagent/logger";
import { openai } from "@ai-sdk/openai";
import { honoServer } from "@voltagent/server-hono";
import { rssNewsletterWorkflow } from "./workflows";
import { initializeSchema } from "./db";

// Create a logger instance
const logger = createPinoLogger({
  name: "voltagent-app",
  level: "info",
});

// Initialize database schema for RSS newsletter workflow
// This creates the necessary tables if they don't exist
await initializeSchema("file:./.voltagent/newsletter.db");

// Configure persistent memory (LibSQL / SQLite)
const memory = new Memory({
  storage: new LibSQLMemoryAdapter({
    url: "file:./.voltagent/memory.db",
    logger: logger.child({ component: "libsql" }),
  }),
});

const agent = new Agent({
  name: "voltagent-app",
  instructions:
    "A helpful assistant that can check articles and create a newsletter according to requirements",
  model: openai("gpt-4o-mini"),
  memory,
});

new VoltAgent({
  agents: {
    agent,
  },
  workflows: {
    rssNewsletterWorkflow,
  },
  server: honoServer(),
  logger,
  voltOpsClient: new VoltOpsClient({
    publicKey: process.env.VOLTAGENT_PUBLIC_KEY || "",
    secretKey: process.env.VOLTAGENT_SECRET_KEY || "",
  }),
});
