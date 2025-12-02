import { getDbClient } from "../../../db";
import type { ArticleFilterResult } from "../types";

/**
 * Article Filter Cache Utilities
 *
 * Caches LLM analysis results for articles to avoid redundant API calls.
 * Cache entries expire after 7 days to ensure freshness.
 *
 * Benefits:
 * - Saves API costs by reusing previous analysis
 * - Faster execution (cache lookups are instant)
 * - Consistent results for the same article
 */

const DB_URL = "file:./.voltagent/newsletter.db";
const CACHE_TTL_DAYS = 7; // Cache entries older than this are considered stale

/**
 * Get cached filter result for an article
 *
 * @param articleLink - The article URL (unique identifier)
 * @returns Cached filter result if found and not expired, null otherwise
 */
export async function getCachedFilterResult(
  articleLink: string
): Promise<ArticleFilterResult | null> {
  const client = getDbClient(DB_URL);

  try {
    // Query cache with TTL check
    const result = await client.execute({
      sql: `
        SELECT is_relevant, reason, confidence, topics, cached_at
        FROM article_filter_cache
        WHERE article_link = ?
          AND datetime(cached_at) > datetime('now', '-${CACHE_TTL_DAYS} days')
      `,
      args: [articleLink],
    });

    if (result.rows.length === 0) {
      return null; // Cache miss or expired
    }

    const row = result.rows[0];

    // Reconstruct the ArticleFilterResult from cached data
    return {
      isRelevant: row.is_relevant === 1,
      reason: row.reason as string,
      confidence: row.confidence as number,
      topics: JSON.parse(row.topics as string) as ("AI" | "Apple" | "both")[],
    };
  } catch (error) {
    console.error(`❌ Cache lookup error for ${articleLink}:`, error);
    return null; // On error, treat as cache miss
  } finally {
    client.close();
  }
}

/**
 * Save filter result to cache
 *
 * @param articleLink - The article URL (unique identifier)
 * @param filterResult - The LLM filter result to cache
 */
export async function setCachedFilterResult(
  articleLink: string,
  filterResult: ArticleFilterResult
): Promise<void> {
  const client = getDbClient(DB_URL);

  try {
    // Use INSERT OR REPLACE to handle duplicates
    await client.execute({
      sql: `
        INSERT OR REPLACE INTO article_filter_cache
          (article_link, is_relevant, reason, confidence, topics, cached_at)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `,
      args: [
        articleLink,
        filterResult.isRelevant ? 1 : 0,
        filterResult.reason,
        filterResult.confidence,
        JSON.stringify(filterResult.topics),
      ],
    });
  } catch (error) {
    // Log but don't throw - cache write failures shouldn't break the workflow
    console.error(`❌ Cache write error for ${articleLink}:`, error);
  } finally {
    client.close();
  }
}

/**
 * Get cache statistics for logging
 *
 * @returns Object with cache stats (total entries, hits, misses, etc.)
 */
export async function getCacheStats(): Promise<{
  totalEntries: number;
  freshEntries: number;
  staleEntries: number;
}> {
  const client = getDbClient(DB_URL);

  try {
    const result = await client.execute(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN datetime(cached_at) > datetime('now', '-${CACHE_TTL_DAYS} days') THEN 1 ELSE 0 END) as fresh,
        SUM(CASE WHEN datetime(cached_at) <= datetime('now', '-${CACHE_TTL_DAYS} days') THEN 1 ELSE 0 END) as stale
      FROM article_filter_cache
    `);

    const row = result.rows[0];

    return {
      totalEntries: (row.total as number) || 0,
      freshEntries: (row.fresh as number) || 0,
      staleEntries: (row.stale as number) || 0,
    };
  } catch (error) {
    console.error("❌ Error getting cache stats:", error);
    return { totalEntries: 0, freshEntries: 0, staleEntries: 0 };
  } finally {
    client.close();
  }
}

/**
 * Clean up stale cache entries
 *
 * Removes cache entries older than TTL to keep database size manageable
 *
 * @returns Number of entries deleted
 */
export async function cleanStaleCache(): Promise<number> {
  const client = getDbClient(DB_URL);

  try {
    const result = await client.execute(`
      DELETE FROM article_filter_cache
      WHERE datetime(cached_at) <= datetime('now', '-${CACHE_TTL_DAYS} days')
    `);

    return result.rowsAffected;
  } catch (error) {
    console.error("❌ Error cleaning stale cache:", error);
    return 0;
  } finally {
    client.close();
  }
}
