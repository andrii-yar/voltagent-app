import { createClient } from "@libsql/client";

/**
 * Database schema for RSS Newsletter workflow
 *
 * This file defines and initializes the database tables needed for the RSS newsletter workflow.
 * Tables:
 * - newsletters: Stores generated newsletters with title, summaries, and analysis
 * - newsletter_articles: Stores individual articles included in each newsletter
 * - workflow_runs: Tracks workflow execution metrics and observability data
 */

/**
 * SQL schema definitions for all tables
 * Each table includes detailed comments explaining its purpose and columns
 */
const SCHEMA_SQL = `
-- ============================================================================
-- NEWSLETTERS TABLE
-- Stores the final generated newsletter content
-- ============================================================================
CREATE TABLE IF NOT EXISTS newsletters (
  id TEXT PRIMARY KEY,                    -- Unique newsletter ID (e.g., newsletter_abc123)
  title TEXT NOT NULL,                    -- Newsletter title (e.g., "AI & Apple Weekly - Nov 26, 2025")
  executive_summary TEXT NOT NULL,        -- 2-3 paragraph overview (200-500 words)
  thematic_analysis TEXT NOT NULL,        -- Analysis of themes and connections (150-400 words)
  generated_at DATETIME NOT NULL,         -- When the newsletter was generated
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP  -- Database insert timestamp
);

-- ============================================================================
-- NEWSLETTER_ARTICLES TABLE
-- Stores individual articles included in each newsletter
-- Links to the parent newsletter and includes filtering metadata
-- ============================================================================
CREATE TABLE IF NOT EXISTS newsletter_articles (
  id TEXT PRIMARY KEY,                    -- Unique article ID
  newsletter_id TEXT NOT NULL,            -- Foreign key to newsletters table
  title TEXT NOT NULL,                    -- Article title from RSS feed
  link TEXT NOT NULL,                     -- Original article URL
  summary TEXT NOT NULL,                  -- LLM-generated summary (50-150 words)
  original_description TEXT,              -- Original RSS description for reference
  confidence_score INTEGER,               -- Filter confidence (0-100)
  filter_reason TEXT,                     -- Why this article was marked relevant
  topics TEXT,                            -- JSON array of topics (e.g., ["AI", "Apple"])
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (newsletter_id) REFERENCES newsletters(id) ON DELETE CASCADE
);

-- ============================================================================
-- WORKFLOW_RUNS TABLE
-- Tracks execution metrics for observability and debugging
-- Stores performance data, retry counts, costs, and error logs
-- ============================================================================
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,                    -- Unique workflow run ID
  newsletter_id TEXT,                     -- Foreign key to newsletters (null if workflow failed)
  started_at DATETIME NOT NULL,           -- Workflow start timestamp
  completed_at DATETIME,                  -- Workflow completion timestamp (null if running/failed)
  execution_time INTEGER,                 -- Total execution time in milliseconds
  status TEXT NOT NULL,                   -- 'success' | 'failed' | 'suspended'
  total_articles INTEGER,                 -- Total articles fetched from RSS
  filtered_articles INTEGER,              -- Number of relevant articles found
  total_retries INTEGER,                  -- Total number of retries across all steps
  total_llm_calls INTEGER,                -- Total LLM API calls made
  estimated_cost REAL,                    -- Estimated cost in USD
  error_log TEXT,                         -- JSON array of errors (if any)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (newsletter_id) REFERENCES newsletters(id) ON DELETE SET NULL
);

-- ============================================================================
-- INDEXES
-- Add indexes for common query patterns to improve performance
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_newsletter_articles_newsletter_id
  ON newsletter_articles(newsletter_id);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_newsletter_id
  ON workflow_runs(newsletter_id);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_status
  ON workflow_runs(status);

CREATE INDEX IF NOT EXISTS idx_newsletters_generated_at
  ON newsletters(generated_at DESC);

-- ============================================================================
-- ARTICLE_FILTER_CACHE TABLE
-- Caches LLM analysis results for articles to avoid redundant API calls
-- Cache entries expire after 7 days to ensure freshness
-- ============================================================================
CREATE TABLE IF NOT EXISTS article_filter_cache (
  article_link TEXT PRIMARY KEY,          -- Article URL (unique identifier)
  is_relevant INTEGER NOT NULL,           -- 1 = relevant, 0 = not relevant
  reason TEXT NOT NULL,                   -- Filter reason (20-200 chars)
  confidence INTEGER NOT NULL,            -- Confidence score (0-100)
  topics TEXT NOT NULL,                   -- JSON array of topics (e.g., '["AI","Apple"]')
  cached_at DATETIME DEFAULT CURRENT_TIMESTAMP,  -- When this was cached
  UNIQUE(article_link)
);

CREATE INDEX IF NOT EXISTS idx_article_cache_link
  ON article_filter_cache(article_link);

CREATE INDEX IF NOT EXISTS idx_article_cache_cached_at
  ON article_filter_cache(cached_at DESC);
`;

/**
 * Initialize the database schema
 *
 * This function creates all necessary tables if they don't exist.
 * It's safe to call multiple times - uses CREATE TABLE IF NOT EXISTS.
 *
 * @param dbUrl - LibSQL database URL (e.g., "file:./.voltagent/newsletter.db")
 * @returns Promise that resolves when schema is initialized
 */
export async function initializeSchema(dbUrl: string): Promise<void> {
  const client = createClient({
    url: dbUrl,
  });

  try {
    // Execute the schema SQL as a single batch
    // LibSQL supports executing multiple statements at once
    await client.batch(
      [
        // Create newsletters table
        `CREATE TABLE IF NOT EXISTS newsletters (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          executive_summary TEXT NOT NULL,
          thematic_analysis TEXT NOT NULL,
          generated_at DATETIME NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`,

        // Create newsletter_articles table
        `CREATE TABLE IF NOT EXISTS newsletter_articles (
          id TEXT PRIMARY KEY,
          newsletter_id TEXT NOT NULL,
          title TEXT NOT NULL,
          link TEXT NOT NULL,
          summary TEXT NOT NULL,
          original_description TEXT,
          confidence_score INTEGER,
          filter_reason TEXT,
          topics TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (newsletter_id) REFERENCES newsletters(id) ON DELETE CASCADE
        )`,

        // Create workflow_runs table
        `CREATE TABLE IF NOT EXISTS workflow_runs (
          id TEXT PRIMARY KEY,
          newsletter_id TEXT,
          started_at DATETIME NOT NULL,
          completed_at DATETIME,
          execution_time INTEGER,
          status TEXT NOT NULL,
          total_articles INTEGER,
          filtered_articles INTEGER,
          total_retries INTEGER,
          total_llm_calls INTEGER,
          estimated_cost REAL,
          error_log TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (newsletter_id) REFERENCES newsletters(id) ON DELETE SET NULL
        )`,

        // Create indexes
        `CREATE INDEX IF NOT EXISTS idx_newsletter_articles_newsletter_id
          ON newsletter_articles(newsletter_id)`,

        `CREATE INDEX IF NOT EXISTS idx_workflow_runs_newsletter_id
          ON workflow_runs(newsletter_id)`,

        `CREATE INDEX IF NOT EXISTS idx_workflow_runs_status
          ON workflow_runs(status)`,

        `CREATE INDEX IF NOT EXISTS idx_newsletters_generated_at
          ON newsletters(generated_at DESC)`,

        // Create article_filter_cache table
        `CREATE TABLE IF NOT EXISTS article_filter_cache (
          article_link TEXT PRIMARY KEY,
          is_relevant INTEGER NOT NULL,
          reason TEXT NOT NULL,
          confidence INTEGER NOT NULL,
          topics TEXT NOT NULL,
          cached_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(article_link)
        )`,

        // Create cache indexes
        `CREATE INDEX IF NOT EXISTS idx_article_cache_link
          ON article_filter_cache(article_link)`,

        `CREATE INDEX IF NOT EXISTS idx_article_cache_cached_at
          ON article_filter_cache(cached_at DESC)`,
      ],
      "write"
    );

    console.log("✅ Database schema initialized successfully");
  } catch (error) {
    console.error("❌ Failed to initialize database schema:", error);
    throw error;
  } finally {
    // Close the client connection
    client.close();
  }
}

/**
 * Get a database client instance
 *
 * Helper function to create a LibSQL client for database operations
 *
 * @param dbUrl - LibSQL database URL
 * @returns LibSQL client instance
 */
export function getDbClient(dbUrl: string) {
  return createClient({
    url: dbUrl,
  });
}
