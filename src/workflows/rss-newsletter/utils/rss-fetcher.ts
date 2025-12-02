import Parser from "rss-parser";
import {
  type RssFeedResult,
  type RssArticle,
  rssFeedResultSchema,
  ValidationError,
} from "../types";
import { withRetry, isNetworkError } from "./retry";

/**
 * RSS Feed Fetcher Utility
 *
 * This utility fetches and parses RSS feeds with robust error handling,
 * retry logic, and validation.
 *
 * Features:
 * - Automatic retry on network errors with exponential backoff
 * - Timeout handling for slow/unresponsive feeds
 * - Schema validation to ensure data quality
 * - Duplicate link detection
 * - Comprehensive error messages for debugging
 */

/**
 * Configuration for RSS fetching
 */
export interface FetchRssConfig {
  /**
   * RSS feed URL to fetch
   */
  feedUrl: string;

  /**
   * Request timeout in milliseconds
   * @default 10000 (10 seconds)
   */
  timeout?: number;

  /**
   * Maximum number of articles to return
   * @default undefined (return all articles)
   */
  maxArticles?: number;

  /**
   * Custom headers to include in the request
   * @default { 'User-Agent': 'VoltAgent-RSS-Newsletter/1.0' }
   */
  headers?: Record<string, string>;
}

/**
 * Default configuration values
 */
const DEFAULT_CONFIG = {
  timeout: 10000, // 10 seconds
  headers: {
    "User-Agent": "VoltAgent-RSS-Newsletter/1.0",
  },
};

/**
 * Fetch and parse an RSS feed with retry logic
 *
 * This function:
 * 1. Fetches the RSS feed from the provided URL
 * 2. Parses the XML into structured data
 * 3. Validates the parsed data against our schema
 * 4. Removes duplicate articles (by link)
 * 5. Returns a validated RssFeedResult
 *
 * Automatically retries on network errors (timeouts, connection failures, DNS errors)
 * but fails immediately on parse errors (malformed XML, invalid structure).
 *
 * @param config - RSS fetch configuration
 * @returns Promise resolving to validated RSS feed data
 * @throws ValidationError if feed doesn't meet validation requirements
 * @throws Error if fetching fails after retries
 *
 * @example
 * ```typescript
 * // Fetch TechCrunch RSS feed
 * const feed = await fetchRssFeed({
 *   feedUrl: 'https://techcrunch.com/feed/',
 * });
 *
 * console.log(`Fetched ${feed.totalArticles} articles`);
 * feed.articles.forEach(article => {
 *   console.log(`- ${article.title}`);
 * });
 * ```
 */
export async function fetchRssFeed(
  config: FetchRssConfig
): Promise<RssFeedResult> {
  const fullConfig = { ...DEFAULT_CONFIG, ...config };

  console.log(`📡 Fetching RSS feed from: ${fullConfig.feedUrl}`);

  // Create RSS parser instance with custom fields configuration
  // This ensures we capture all relevant fields from the feed
  const parser = new Parser({
    timeout: fullConfig.timeout,
    headers: fullConfig.headers,
    customFields: {
      item: [
        ["content:encoded", "contentEncoded"], // Full article content (if available)
        ["dc:creator", "creator"], // Article author
      ],
    },
  });

  // Fetch and parse the RSS feed with retry logic
  // Only retry on network errors, not parse errors
  const feed = await withRetry(
    async () => {
      try {
        // Parse the RSS feed
        // This performs an HTTP request and XML parsing
        const result = await parser.parseURL(fullConfig.feedUrl);
        return result;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));

        // Check if this is a parse error (malformed XML)
        // Parse errors should not be retried as they won't succeed
        if (
          err.message.includes("Invalid XML") ||
          err.message.includes("Parse error") ||
          err.message.includes("Unexpected token")
        ) {
          throw new ValidationError("Failed to parse RSS feed: malformed XML", {
            feedUrl: fullConfig.feedUrl,
            originalError: err.message,
          });
        }

        // Re-throw other errors for retry logic
        throw err;
      }
    },
    {
      maxAttempts: 3,
      shouldRetry: (error) => {
        // Only retry network errors
        // Don't retry parse/validation errors (they won't succeed on retry)
        if (error.name === "ValidationError") {
          return false;
        }
        return isNetworkError(error);
      },
      onRetry: (error, attempt, delay) => {
        console.log(
          `⚠️  RSS fetch failed (attempt ${attempt}/3). Retrying in ${delay}ms...`,
          error.message
        );
      },
    }
  );

  console.log(`✅ Successfully fetched RSS feed: ${feed.title || "Untitled"}`);

  // Transform the feed items into our RssArticle format
  const articles: RssArticle[] = feed.items.map((item) => ({
    title: item.title || "Untitled",
    link: item.link || "",
    description: item.contentSnippet || (item as any).description || "",
    pubDate: item.pubDate || new Date().toISOString(),
    contentSnippet: item.contentSnippet,
    creator: item.creator as string | undefined,
    categories: item.categories,
  }));

  // Remove duplicate articles (same link)
  // This can happen with some RSS feeds
  const uniqueArticles = removeDuplicateArticles(articles);

  if (uniqueArticles.length < articles.length) {
    console.log(
      `ℹ️  Removed ${articles.length - uniqueArticles.length} duplicate articles`
    );
  }

  // Apply maxArticles limit if specified
  const finalArticles = fullConfig.maxArticles
    ? uniqueArticles.slice(0, fullConfig.maxArticles)
    : uniqueArticles;

  // Create the result object
  const result: RssFeedResult = {
    articles: finalArticles,
    fetchedAt: new Date(),
    feedUrl: fullConfig.feedUrl,
    totalArticles: finalArticles.length,
  };

  // Validate the result against our schema
  try {
    rssFeedResultSchema.parse(result);
  } catch (error) {
    // If validation fails, throw a descriptive error
    throw new ValidationError(
      "RSS feed validation failed: insufficient articles or invalid data",
      {
        feedUrl: fullConfig.feedUrl,
        articleCount: finalArticles.length,
        minimumRequired: 10,
        validationError: error,
      }
    );
  }

  console.log(
    `📊 RSS fetch complete: ${result.totalArticles} articles validated`
  );

  return result;
}

/**
 * Remove duplicate articles from an array based on their link URL
 *
 * @param articles - Array of RSS articles
 * @returns Array with duplicates removed (keeps first occurrence)
 */
function removeDuplicateArticles(articles: RssArticle[]): RssArticle[] {
  const seen = new Set<string>();
  const unique: RssArticle[] = [];

  for (const article of articles) {
    // Skip articles without a link
    if (!article.link) {
      console.warn(`⚠️  Skipping article without link: ${article.title}`);
      continue;
    }

    // Normalize the link (remove trailing slashes, convert to lowercase)
    const normalizedLink = article.link.toLowerCase().replace(/\/$/, "");

    if (!seen.has(normalizedLink)) {
      seen.add(normalizedLink);
      unique.push(article);
    }
  }

  return unique;
}

/**
 * Quick validation check without fetching
 * Useful for testing if a URL is a valid RSS feed
 *
 * @param feedUrl - RSS feed URL to validate
 * @returns Promise resolving to true if valid, false otherwise
 */
export async function isValidRssFeed(feedUrl: string): Promise<boolean> {
  try {
    await fetchRssFeed({ feedUrl, maxArticles: 1 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Constants for common RSS feed URLs
 * Useful for testing and development
 */
export const RSS_FEEDS = {
  TECHCRUNCH: "https://techcrunch.com/feed/",
  THE_VERGE: "http://www.theverge.com/rss/full.xml",
  HACKER_NEWS: "http://news.ycombinator.com/rss",
  VENTURE_BEAT: "http://venturebeat.com/feed/",
} as const;
