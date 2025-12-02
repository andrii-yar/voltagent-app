import { z } from "zod";

/**
 * TypeScript types and Zod schemas for RSS Newsletter Workflow
 *
 * This file defines all the data structures used throughout the workflow.
 * Each step has corresponding input/output schemas with validation rules.
 *
 * Workflow Steps:
 * 1. Fetch RSS Feed → RssFeedResult
 * 2. Filter Articles → ArticleFilterResult (per article)
 * 3. Extract Themes → ThemeExtractionResult
 * 4. Generate Newsletter → NewsletterResult
 * 5. Persist & Return → Final output
 */

// ============================================================================
// STEP 1: FETCH RSS FEED
// ============================================================================

/**
 * Schema for a single RSS article fetched from the feed
 * Represents raw data from TechCrunch RSS feed
 */
export const rssArticleSchema = z.object({
  title: z.string().min(1, "Title cannot be empty"),
  link: z.string().url("Must be a valid URL"),
  description: z.string().min(1, "Description cannot be empty"),
  pubDate: z.string().min(1, "Publication date is required"),
  contentSnippet: z.string().optional(), // Optional text snippet without HTML
  creator: z.string().optional(), // Article author if available
  categories: z.array(z.string()).optional(), // Article categories/tags
});

export type RssArticle = z.infer<typeof rssArticleSchema>;

/**
 * Schema for the result of fetching and parsing the RSS feed
 * Output of Step 1
 */
export const rssFeedResultSchema = z.object({
  articles: z
    .array(rssArticleSchema)
    .min(10, "Must fetch at least 10 articles"), // Ensure we have enough content
  fetchedAt: z.date(),
  feedUrl: z.string().url(),
  totalArticles: z.number().int().positive(),
});

export type RssFeedResult = z.infer<typeof rssFeedResultSchema>;

// ============================================================================
// STEP 2: FILTER ARTICLES (LLM-based)
// ============================================================================

/**
 * Schema for LLM output when filtering a single article
 * The LLM determines if an article is relevant to "AI and Apple" topics
 */
export const articleFilterResultSchema = z.object({
  isRelevant: z.boolean().describe(
    "Whether the article is relevant to AI and Apple topics"
  ),
  reason: z
    .string()
    .min(20, "Reason must be at least 20 characters")
    .max(200, "Reason must not exceed 200 characters")
    .describe(
      "Explanation of why the article is or isn't relevant (20-200 chars)"
    ),
  confidence: z
    .number()
    .int()
    .min(0, "Confidence must be 0-100")
    .max(100, "Confidence must be 0-100")
    .describe("Confidence score from 0 (not confident) to 100 (very confident)"),
  topics: z
    .array(z.enum(["AI", "Apple", "both"]))
    .describe("Which topics this article relates to (empty array if not relevant)"),
});

export type ArticleFilterResult = z.infer<typeof articleFilterResultSchema>;

/**
 * Combined article with original data + filter results
 * Used internally to track which articles passed filtering
 */
export const filteredArticleSchema = rssArticleSchema.extend({
  filterResult: articleFilterResultSchema,
});

export type FilteredArticle = z.infer<typeof filteredArticleSchema>;

// ============================================================================
// STEP 3: EXTRACT THEMES
// ============================================================================

/**
 * Schema for a single theme identified across articles
 * The LLM identifies common patterns and connections
 */
export const themeSchema = z.object({
  name: z
    .string()
    .min(3, "Theme name must be at least 3 characters")
    .max(50, "Theme name must not exceed 50 characters")
    .describe("Concise theme name (3-50 characters)"),
  description: z
    .string()
    .min(120, "Theme description must be at least 120 characters (~20 words)")
    .max(700, "Theme description must not exceed 700 characters (~100 words)")
    .describe("Detailed description of the theme and its significance (20-100 words)"),
  articleIndexes: z
    .array(z.number().int().nonnegative())
    .min(2, "Each theme must reference at least 2 articles")
    .describe("Array of article indexes that demonstrate this theme"),
});

export type Theme = z.infer<typeof themeSchema>;

/**
 * Schema for theme extraction output
 * Output of Step 3
 */
export const themeExtractionResultSchema = z.object({
  themes: z
    .array(themeSchema)
    .min(1, "Must identify at least 1 theme")
    .max(4, "Should identify at most 4 themes")
    .describe("Array of 1-4 themes identified across the articles"),
});

export type ThemeExtractionResult = z.infer<typeof themeExtractionResultSchema>;

// ============================================================================
// STEP 4: GENERATE NEWSLETTER
// ============================================================================

/**
 * Schema for a newsletter article summary
 * Simplified article format for the final newsletter
 */
export const newsletterArticleSchema = z.object({
  title: z.string().min(1, "Article title is required"),
  link: z.string().url("Must be a valid URL"),
  summary: z
    .string()
    .min(250, "Summary must be at least 250 characters (~50 words)")
    .max(1000, "Summary must not exceed 1000 characters (~150 words)")
    .describe("Concise 2-3 sentence summary (50-150 words)"),
});

export type NewsletterArticle = z.infer<typeof newsletterArticleSchema>;

/**
 * Schema for the final generated newsletter
 * Output of Step 4
 */
/**
 * Schema for LLM-generated newsletter content (without generatedAt)
 * The generatedAt field is added by the workflow after generation
 */
export const newsletterLLMSchema = z.object({
  title: z
    .string()
    .min(10, "Title must be at least 10 characters")
    .max(220, "Title must not exceed 120 characters")
    .describe("Newsletter title including date"),
  executiveSummary: z
    .string()
    .min(1000, "Executive summary must be at least 1000 characters (~200 words)")
    .max(3500, "Executive summary must not exceed 3500 characters (~500 words)")
    .describe("2-3 paragraph overview (200-500 words)"),
  articles: z
    .array(newsletterArticleSchema)
    .min(1, "Must include at least 1 article")
    .describe("Array of article summaries with links"),
  thematicAnalysis: z
    .string()
    .min(750, "Thematic analysis must be at least 750 characters (~150 words)")
    .max(2500, "Thematic analysis must not exceed 2500 characters (~400 words)")
    .describe("Analysis of themes and connections across articles (150-400 words)"),
});

/**
 * Schema for the complete newsletter result (with generatedAt added)
 * This is the final type after the workflow adds the timestamp
 */
export const newsletterResultSchema = newsletterLLMSchema.extend({
  generatedAt: z.date().describe("Timestamp when newsletter was generated"),
});

export type NewsletterLLMOutput = z.infer<typeof newsletterLLMSchema>;
export type NewsletterResult = z.infer<typeof newsletterResultSchema>;

// ============================================================================
// WORKFLOW EXECUTION METADATA
// ============================================================================

/**
 * Schema for tracking workflow execution metrics
 * Stored in workflow_runs table for observability
 */
export const workflowMetricsSchema = z.object({
  totalArticlesFetched: z.number().int().nonnegative(),
  articlesFiltered: z.number().int().nonnegative(),
  themesExtracted: z.number().int().nonnegative(),
  totalLLMCalls: z.number().int().nonnegative(),
  totalRetries: z.number().int().nonnegative(),
  executionTimeMs: z.number().int().positive(),
  estimatedCostUsd: z.number().nonnegative(),
});

export type WorkflowMetrics = z.infer<typeof workflowMetricsSchema>;

/**
 * Schema for workflow configuration options
 * Allows customization of workflow behavior
 */
export const workflowOptionsSchema = z.object({
  minArticles: z
    .number()
    .int()
    .positive()
    .default(5)
    .describe("Minimum number of filtered articles required"),
  maxArticles: z
    .number()
    .int()
    .positive()
    .default(50)
    .describe("Maximum number of articles to process from feed"),
  confidenceThreshold: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(70)
    .describe("Minimum confidence score to include an article"),
  useCache: z
    .boolean()
    .default(true)
    .describe("Enable article filter result caching (default: true)"),
});

export type WorkflowOptions = z.infer<typeof workflowOptionsSchema>;

// ============================================================================
// FINAL WORKFLOW OUTPUT
// ============================================================================

/**
 * Schema for the complete workflow output
 * Returned to the API caller when workflow completes successfully
 */
export const workflowOutputSchema = z.object({
  workflowRunId: z.string().describe("Unique workflow run identifier"),
  status: z
    .enum(["completed", "failed", "suspended", "insufficient_content"])
    .describe("Final workflow status"),
  newsletter: newsletterResultSchema.optional(),
  metrics: workflowMetricsSchema,
  error: z.string().optional().describe("Error message if workflow failed"),
});

export type WorkflowOutput = z.infer<typeof workflowOutputSchema>;

// ============================================================================
// ERROR TYPES
// ============================================================================

/**
 * Custom error class for validation failures
 * Thrown when LLM output or data doesn't meet validation rules
 */
export class ValidationError extends Error {
  constructor(
    message: string,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Custom error class for retry exhaustion
 * Thrown when all retry attempts have been used up
 */
export class RetryExhaustedError extends Error {
  constructor(
    message: string,
    public attempts: number,
    public lastError?: Error
  ) {
    super(message);
    this.name = "RetryExhaustedError";
  }
}
