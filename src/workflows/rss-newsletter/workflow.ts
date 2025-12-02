import { createWorkflowChain } from "@voltagent/core";
import {
  type RssFeedResult,
  type FilteredArticle,
  type ThemeExtractionResult,
  type NewsletterResult,
  type WorkflowMetrics,
  workflowOptionsSchema,
  workflowOutputSchema,
  articleFilterResultSchema,
  themeExtractionResultSchema,
  newsletterLLMSchema,
} from "./types";
import {
  fetchRssFeed,
  RSS_FEEDS,
  withRetry,
  isRateLimitError,
  isAISchemaValidationError,
  validateArticleFilterResult,
  validateThemeExtraction,
  validateNewsletterGeneration,
  calculateQualityScore,
  generateObjectWithFallback,
  isFallbackAvailable,
  getCachedFilterResult,
  setCachedFilterResult,
} from "./utils";

/**
 * RSS Newsletter Workflow
 *
 * This workflow implements an intelligent RSS newsletter generator that:
 * 1. Fetches articles from TechCrunch RSS feed
 * 2. Filters articles using LLM-based analysis for "AI and Apple" relevance
 * 3. Extracts common themes and connections across filtered articles
 * 4. Generates a polished newsletter with summaries and thematic analysis
 * 5. Persists results to database and returns the newsletter
 *
 * Key Features:
 * - LLM-powered content filtering and analysis
 * - Parallel processing for article filtering (batches of 5)
 * - Aggressive retry logic with exponential backoff
 * - Comprehensive validation and hallucination prevention
 * - Rich observability metrics and error tracking
 * - Quality scoring for output evaluation
 *
 * Execution Model: On-demand via HTTP API
 * Expected Duration: 15-30 seconds for typical feed (30-50 articles)
 * Estimated Cost: ~$0.10-0.50 per run (depending on article count)
 */

/**
 * Constants for the workflow
 */
const TECHCRUNCH_FEED_URL = RSS_FEEDS.TECHCRUNCH;
const ARTICLE_FILTER_BATCH_SIZE = 5; // Process 5 articles in parallel
const MIN_CONFIDENCE_THRESHOLD = 70; // Minimum confidence to include article

/**
 * Main RSS Newsletter Workflow
 *
 * Input: Workflow options (optional)
 * Output: Newsletter with metrics
 */
export const rssNewsletterWorkflow = createWorkflowChain({
  id: "rss-newsletter",
  name: "RSS Newsletter Generator",
  purpose:
    "Fetches RSS feed, filters articles by AI/Apple topics, and generates a weekly-style newsletter",

  // ============================================================================
  // WORKFLOW INPUT SCHEMA
  // Defines what the workflow expects as input when triggered
  // ============================================================================
  input: workflowOptionsSchema.optional().default({}),

  // ============================================================================
  // WORKFLOW OUTPUT SCHEMA
  // Defines what the workflow returns when completed
  // ============================================================================
  result: workflowOutputSchema,
})
  // ===========================================================================
  // STEP 1: FETCH RSS FEED
  // Fetches and parses the TechCrunch RSS feed
  // ===========================================================================
  .andThen({
    id: "fetch-rss",
    execute: async ({ data: options }) => {
      console.log("🚀 Step 1: Fetching RSS feed from TechCrunch...");

      // Log AI provider configuration
      if (isFallbackAvailable()) {
        console.log(
          "   ℹ️  AI Provider: OpenAI (primary) with Claude fallback enabled"
        );
      } else {
        console.log("   ℹ️  AI Provider: OpenAI only (no fallback configured)");
      }

      // Start timing this step
      const startTime = Date.now();

      try {
        // Fetch the RSS feed with retry logic built-in
        // The fetchRssFeed utility handles:
        // - Network errors with exponential backoff
        // - Parse errors (fails immediately)
        // - Validation (minimum 10 articles)
        const feedResult: RssFeedResult = await fetchRssFeed({
          feedUrl: TECHCRUNCH_FEED_URL,
          maxArticles: options?.maxArticles,
        });

        const duration = Date.now() - startTime;

        console.log(
          `✅ Step 1 complete: Fetched ${feedResult.totalArticles} articles in ${duration}ms`
        );

        // Return the feed result along with original options
        return {
          options,
          feedResult,
          metrics: {
            step1Duration: duration,
            totalArticlesFetched: feedResult.totalArticles,
          },
        };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("❌ Step 1 failed:", err.message);
        throw err;
      }
    },
  })

  // ===========================================================================
  // STEP 2: FILTER ARTICLES (PARALLEL LLM CALLS WITH AUTO-RETRY)
  // Uses LLM (OpenAI primary, Claude fallback) to determine which articles are relevant to "AI and Apple"
  // Processes articles in parallel batches for performance
  // If insufficient articles found, automatically fetches more articles and retries
  // Retry sequence: 20 articles → 30 articles → 40 articles
  // ===========================================================================
  .andThen({
    id: "filter-articles",
    execute: async ({ data }) => {
      const startTime = Date.now();
      const { options } = data;
      const minArticles = options?.minArticles ?? 5;
      const confidenceThreshold = options?.confidenceThreshold ?? MIN_CONFIDENCE_THRESHOLD;
      const useCache = options?.useCache ?? true;

      let currentFeedResult = data.feedResult;
      let allFilteredArticles: FilteredArticle[] = [];
      let totalLLMCalls = 0;
      let totalRetries = 0;
      let cacheHits = 0;
      let cacheMisses = 0;
      let fetchAttempts = 0;
      const maxFetchAttempts = 3;
      const articleCounts = [20, 30, 40]; // Progressive increase

      try {
        // Try fetching and filtering with increasing article counts
        while (fetchAttempts < maxFetchAttempts && allFilteredArticles.length < minArticles) {
          fetchAttempts++;
          const targetArticleCount = articleCounts[fetchAttempts - 1];

          // Re-fetch if this isn't the first attempt
          if (fetchAttempts > 1) {
            console.log(
              `\n🔄 Attempt ${fetchAttempts}: Fetching ${targetArticleCount} articles (previous attempt: ${allFilteredArticles.length}/${minArticles} required)...`
            );

            try {
              currentFeedResult = await fetchRssFeed({
                feedUrl: TECHCRUNCH_FEED_URL,
                maxArticles: targetArticleCount,
              });
              console.log(
                `✅ Fetched ${currentFeedResult.totalArticles} articles`
              );
            } catch (error) {
              console.error(`❌ Failed to fetch more articles:`, error);
              break; // Stop trying if fetch fails
            }
          } else {
            console.log(
              `🔍 Step 2: Filtering ${currentFeedResult.totalArticles} articles for AI/Apple relevance...`
            );
          }

          const filteredArticles: FilteredArticle[] = [];

          // Process articles in batches to avoid rate limits
          // Batch size of 5 balances speed vs. API limits
          for (
            let i = 0;
            i < currentFeedResult.articles.length;
            i += ARTICLE_FILTER_BATCH_SIZE
          ) {
            const batch = currentFeedResult.articles.slice(
              i,
              i + ARTICLE_FILTER_BATCH_SIZE
            );

            console.log(
              `   Processing batch ${Math.floor(i / ARTICLE_FILTER_BATCH_SIZE) + 1}/${Math.ceil(currentFeedResult.articles.length / ARTICLE_FILTER_BATCH_SIZE)} (${batch.length} articles)...`
            );

            // Process each article in the batch in parallel
            const batchPromises = batch.map(async (article) => {
            let retryCount = 0;

            try {
              let result: typeof articleFilterResultSchema._type;

              // Check cache first to avoid redundant LLM calls (if caching is enabled)
              const cachedResult = useCache ? await getCachedFilterResult(article.link) : null;

              if (cachedResult) {
                // Cache hit - use cached result
                cacheHits++;
                result = cachedResult;
                console.log(`      ✅ Cache hit: "${article.title.slice(0, 50)}..."`);
              } else {
                // Cache miss (or caching disabled) - call LLM
                if (useCache) {
                  cacheMisses++;
                }

              // Call LLM with retry logic for rate limits
              // Uses fallback to Claude if OpenAI quota is exceeded
              result = await withRetry(
                async () => {
                  totalLLMCalls++;

                  // Use generateObjectWithFallback for automatic OpenAI → Claude fallback
                  // This ensures the workflow continues even if OpenAI rate limits are hit
                  const response = await generateObjectWithFallback({
                    schema: articleFilterResultSchema,
                    prompt: `Analyze this article and determine if it's relevant to "AI and Apple" topics.

Article:
Title: ${article.title}
Description: ${article.description}

Determine relevance based on:
- AI topics: artificial intelligence, machine learning, ChatGPT, LLMs, neural networks, deep learning, AI ethics, AI regulation, etc.
- Apple topics: Apple Inc., iPhone, Mac, iOS, iPadOS, macOS, Tim Cook, App Store, Apple Silicon, etc.

The article is relevant if it discusses:
1. AI technologies, developments, or companies (OpenAI, Google AI, etc.)
2. Apple products, services, or company news
3. Both AI and Apple together (ideal)

Return your analysis with:
- isRelevant: true if the article discusses AI or Apple topics, false otherwise
- reason: Specific explanation of why it is or isn't relevant (20-200 chars)
- confidence: Score from 0-100 indicating your confidence in this assessment
- topics: Array of topics this article relates to. Use ["AI"] for AI topics, ["Apple"] for Apple topics, ["both"] if it discusses both together. IMPORTANT: If the article is NOT relevant (isRelevant=false), return an empty array []

CRITICAL: Do not use "none" or any other values in the topics array. Only use "AI", "Apple", or "both". For irrelevant articles, use an empty array.

Be specific in your reasoning and cite exact topics from the article.`,
                  });

                  return response;
                },
                {
                  maxAttempts: 3,
                  shouldRetry: (error, attempt) => {
                    // Retry on rate limits
                    if (isRateLimitError(error)) return true;

                    // Retry on AI schema validation errors (first 2 attempts)
                    // LLMs are non-deterministic, so retry might produce valid output
                    if (isAISchemaValidationError(error) && attempt < 2) {
                      return true;
                    }

                    return false;
                  },
                  onRetry: (error, attempt) => {
                    retryCount++;
                    totalRetries++;
                    console.log(
                      `      ⚠️  Article "${article.title.slice(0, 50)}..." retry ${attempt}/3:`,
                      error.message
                    );
                  },
                }
              );

              // Perform semantic validation beyond schema validation
              // This catches issues like generic responses or missing topic mentions
              validateArticleFilterResult(result, article.title);

              // Cache the LLM result AFTER validation succeeds (if caching is enabled)
              // Only successful, validated results are cached
              if (useCache) {
                await setCachedFilterResult(article.link, result);
              }
              }

              // Article passed both schema and semantic validation

              // Only include articles that meet the confidence threshold and are relevant
              if (result.isRelevant && result.confidence >= confidenceThreshold) {
                return {
                  ...article,
                  filterResult: result,
                } as FilteredArticle;
              }

              return null;
            } catch (error) {
                console.log('error', error)
              const err = error instanceof Error ? error : new Error(String(error));
              // Skip this article instead of failing the entire workflow
              return null;
            }
          });

          // Wait for all articles in this batch to complete
          const batchResults = await Promise.all(batchPromises);

            // Add non-null results to filtered articles
            filteredArticles.push(
              ...batchResults.filter(
                (result): result is FilteredArticle => result !== null
              )
            );
          }

          // Accumulate all filtered articles from this attempt
          allFilteredArticles.push(...filteredArticles);

          console.log(
            `   ✅ Batch complete: ${filteredArticles.length} relevant articles found (total: ${allFilteredArticles.length}/${minArticles} required)`
          );

          // Check if we have enough articles now
          if (allFilteredArticles.length >= minArticles) {
            console.log(
              `   🎯 Success! Found ${allFilteredArticles.length} articles, continuing to theme extraction.`
            );
            break; // We have enough, exit the retry loop
          }
        }

        // Final check after all attempts
        const duration = Date.now() - startTime;
        const insufficientArticles = allFilteredArticles.length < minArticles;

        if (insufficientArticles) {
          console.log(
            `\n⚠️  Step 2 complete after ${fetchAttempts} attempt(s): Only ${allFilteredArticles.length}/${currentFeedResult.totalArticles} articles passed filter (minimum: ${minArticles})`
          );
          console.log(
            `   ℹ️  Insufficient articles for newsletter generation. Workflow will complete with insufficient_content status.`
          );
        } else {
          console.log(
            `\n✅ Step 2 complete: ${allFilteredArticles.length}/${currentFeedResult.totalArticles} articles passed filter in ${duration}ms`
          );
        }

        console.log(
          `   📊 Fetch attempts: ${fetchAttempts}, LLM calls: ${totalLLMCalls}, Retries: ${totalRetries}`
        );

        if (useCache) {
          console.log(
            `   💾 Cache: ${cacheHits} hits, ${cacheMisses} misses (${cacheHits + cacheMisses > 0 ? ((cacheHits / (cacheHits + cacheMisses)) * 100).toFixed(1) : 0}% hit rate)`
          );
        } else {
          console.log(`   💾 Cache: disabled`);
        }

        // Calculate average confidence of filtered articles (only if we have articles)
        const avgConfidence = allFilteredArticles.length > 0
          ? allFilteredArticles.reduce((sum, a) => sum + a.filterResult.confidence, 0) /
            allFilteredArticles.length
          : 0;

        if (allFilteredArticles.length > 0) {
          console.log(`   💯 Average confidence: ${avgConfidence.toFixed(1)}`);
        }

        return {
          ...data,
          feedResult: currentFeedResult, // Update with latest feed result
          filteredArticles: allFilteredArticles,
          insufficientArticles,
          metrics: {
            ...data.metrics,
            step2Duration: duration,
            articlesFiltered: allFilteredArticles.length,
            avgConfidence,
            filterLLMCalls: totalLLMCalls,
            filterRetries: totalRetries,
          },
        };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("❌ Step 2 failed:", err.message);
        throw err;
      }
    },
  })

  // ===========================================================================
  // STEP 3: EXTRACT THEMES
  // Uses LLM to identify common themes and connections across filtered articles
  // ===========================================================================
  .andThen({
    id: "extract-themes",
    execute: async ({ data }) => {
      // Skip if insufficient articles
      if (data.insufficientArticles) {
        console.log(`⏩ Step 3: Skipped (insufficient articles)`);
        return {
          ...data,
          themes: [],
          metrics: {
            ...data.metrics,
            step3Duration: 0,
            themesExtracted: 0,
            themeExtractionRetries: 0,
          },
        };
      }

      console.log(
        `🎯 Step 3: Extracting themes from ${data.filteredArticles.length} articles...`
      );

      const startTime = Date.now();
      let retryCount = 0;

      try {
        // Build article list for prompt
        const articlesList = data.filteredArticles
          .map(
            (article, index) =>
              `[${index}] ${article.title}\n    ${article.description.slice(0, 200)}...`
          )
          .join("\n\n");

        // Call LLM with retry logic and fallback to Claude
        const result: ThemeExtractionResult = await withRetry(
          async () => {
            const response = await generateObjectWithFallback({
              schema: themeExtractionResultSchema,
              prompt: `Analyze these ${data.filteredArticles.length} articles about AI and Apple and identify 2-4 common themes or patterns.

Articles:
${articlesList}

For each theme:
1. **Name**: Concise theme name (3-50 characters, ideally 3-5 words)
2. **Description**: Detailed explanation of the pattern or connection (20-100 words, approximately 120-700 characters)
3. **Article Indexes**: Reference which articles demonstrate this theme (by index number [0-${data.filteredArticles.length - 1}])
   - CRITICAL: Must reference at least 2 articles per theme
   - CRITICAL: Only use valid indexes between 0 and ${data.filteredArticles.length - 1}

Look for:
- Technology trends (new AI capabilities, Apple product innovations)
- Business strategies (partnerships, market moves, competitive dynamics)
- Industry impacts (how AI is changing industries, Apple's ecosystem effects)
- Innovations (breakthrough features, novel applications)
- Controversies or challenges (regulation, privacy, market concerns)

STRICT REQUIREMENTS:
- Identify 2-4 themes total (not fewer, not more)
- Each theme description: 20-100 words
- Each theme must reference at least 2 articles
- Use only valid article indexes

Identify themes that connect multiple articles and reveal larger patterns in the AI and Apple ecosystem.`,
            });

            // Validate the extracted themes INSIDE retry block
            // This way, validation errors will trigger retries
            validateThemeExtraction(response, data.filteredArticles.length);

            return response;
          },
          {
            maxAttempts: 3,
            shouldRetry: (error, attempt) => {
              // Retry on rate limits
              if (isRateLimitError(error)) {
                return true;
              }

              // Retry on AI SDK schema validation errors (first 2 attempts)
              if (isAISchemaValidationError(error) && attempt < 2) {
                console.log(
                  `   ⚠️  Schema validation failed, retrying (attempt ${attempt + 1}/3)...`
                );
                console.log(`   📋 Schema error: ${error.message}`);
                return true;
              }

              // Also retry on semantic validation errors (first 2 attempts)
              if (error.name === "ValidationError" && attempt < 2) {
                console.log(
                  `   ⚠️  Validation failed, retrying (attempt ${attempt + 1}/3)...`
                );
                console.log(`   📋 Validation error: ${error.message}`);
                return true;
              }

              return false;
            },
            onRetry: (error, attempt) => {
              retryCount++;
              console.log(`   ⚠️  Theme extraction retry ${attempt}/3:`, error.message);
            },
          }
        );

        const duration = Date.now() - startTime;

        console.log(
          `✅ Step 3 complete: Extracted ${result.themes.length} themes in ${duration}ms`
        );
        result.themes.forEach((theme, i) => {
          console.log(
            `   ${i + 1}. ${theme.name} (${theme.articleIndexes.length} articles)`
          );
        });

        return {
          ...data,
          themes: result.themes,
          metrics: {
            ...data.metrics,
            step3Duration: duration,
            themesExtracted: result.themes.length,
            themeExtractionRetries: retryCount,
          },
        };
      } catch (error) {
          console.log('error', error)
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("❌ Step 3 failed:", err.message);
        throw err;
      }
    },
  })

  // ===========================================================================
  // STEP 4: GENERATE NEWSLETTER
  // Synthesizes filtered articles and themes into a polished newsletter
  // ===========================================================================
  .andThen({
    id: "generate-newsletter",
    execute: async ({ data }) => {
      // Skip if insufficient articles
      if (data.insufficientArticles) {
        console.log(`⏩ Step 4: Skipped (insufficient articles)`);
        return {
          ...data,
          newsletter: undefined,
          metrics: {
            ...data.metrics,
            step4Duration: 0,
            newsletterRetries: 0,
            qualityScore: 0,
          },
        };
      }

      console.log(
        `📝 Step 4: Generating newsletter from ${data.filteredArticles.length} articles and ${data.themes.length} themes...`
      );

      const startTime = Date.now();
      let retryCount = 0;

      try {
        // Build article list with links for prompt
        const articlesWithLinks = data.filteredArticles
          .map(
            (article, index) =>
              `[${index}] ${article.title}\n    Link: ${article.link}\n    ${article.description}`
          )
          .join("\n\n");

        // Build themes list for prompt
        const themesList = data.themes
          .map(
            (theme, index) =>
              `${index + 1}. ${theme.name}\n   ${theme.description}\n   Articles: ${theme.articleIndexes.join(", ")}`
          )
          .join("\n\n");

        // Get today's date for the newsletter title
        const today = new Date();
        const dateStr = today.toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        });

        // Call LLM with retry and validation, fallback to Claude if needed
        const result: NewsletterResult = await withRetry(
          async () => {
            const response = await generateObjectWithFallback({
              schema: newsletterLLMSchema,
              prompt: `Create a weekly email newsletter about AI and Apple news.

Filtered Articles (${data.filteredArticles.length}):
${articlesWithLinks}

Identified Themes:
${themesList}

Generate a newsletter with:

1. **Title** (10-120 characters):
   - Include today's date (${dateStr}) in the title
   - Make it engaging and reflect the top themes
   - CRITICAL: Keep under 120 characters total

2. **Executive Summary** (200-500 words, 2-3 paragraphs):
   - Open with the most significant development or trend
   - Highlight key insights across the articles
   - Connect to larger industry implications
   - Write as if emailing to engaged professionals who follow AI and Apple
   - CRITICAL: Must be 150-500 words (approximately 1000-3500 characters)

3. **Article Summaries** (MUST be an array of objects, NOT a string):
   - For each article, write a 2-3 sentence summary (50-150 words each)
   - Focus on insights and implications, not just facts
   - Include the EXACT original link URL (do NOT modify or create links)
   - Order articles by importance/relevance
   - CRITICAL: Each summary must be 40-150 words (approximately 250-1000 characters)
   - CRITICAL: Return articles as an ARRAY of objects, NOT as a JSON string

4. **Thematic Analysis** (150-400 words):
   - Connect the articles via the identified themes
   - Reference themes by name
   - Discuss patterns, implications, and what it means for the industry
   - End with a forward-looking perspective
   - CRITICAL: Must be 150-400 words (approximately 750-2500 characters)

STRICT LENGTH REQUIREMENTS:
- Title: Maximum 120 characters (including date)
- Executive Summary: 150-500 words
- Each Article Summary: 40-150 words
- Thematic Analysis: 150-400 words

Important:
- Use ONLY the provided article links - do NOT create or modify URLs
- Reference the themes identified above by their exact names
- Write in a professional but engaging tone
- Focus on insights and connections, not just summaries
- Do not invent quotes, statistics, or facts not in the articles
- STAY WITHIN THE LENGTH LIMITS - exceeding them will cause validation failure

CRITICAL - Expected JSON Structure:
{
  "title": "string (max 120 chars)",
  "executiveSummary": "string (200-500 words)",
  "articles": [
    {
      "title": "string",
      "link": "string (URL)",
      "summary": "string (50-150 words)"
    }
  ],
  "thematicAnalysis": "string (150-400 words)"
}

DO NOT stringify the articles array - return it as an actual array of objects.`,
            });

            // Parse the generated date
            const newsletter = {
              ...response,
              generatedAt: new Date(),
            };

            // Validate the generated newsletter INSIDE the retry block
            // This way, validation errors will trigger retries
            validateNewsletterGeneration(newsletter, data.filteredArticles, data.themes);

            return newsletter;
          },
          {
            maxAttempts: 3,
            shouldRetry: (error, attempt) => {
              // Retry on rate limits
              if (isRateLimitError(error)) {
                return true;
              }

              // Retry on AI SDK schema validation errors (first 2 attempts)
              // These are errors where LLM output doesn't match the Zod schema
              if (isAISchemaValidationError(error) && attempt < 2) {
                console.log(
                  `   ⚠️  Schema validation failed, retrying (attempt ${attempt + 1}/3)...`
                );
                console.log(`   📋 Schema error: ${error.message}`);
                return true;
              }

              // Also retry on semantic validation errors (first 2 attempts)
              // These are custom validation checks beyond schema validation
              if (error.name === "ValidationError" && attempt < 2) {
                console.log(
                  `   ⚠️  Validation failed, retrying (attempt ${attempt + 1}/3)...`
                );
                console.log(`   📋 Validation error: ${error.message}`);

                // Log details if available
                if (error instanceof Error && 'details' in error) {
                  console.log(`   📊 Details:`, JSON.stringify((error as any).details, null, 2));
                }

                return true;
              }

              return false;
            },
            onRetry: (error, attempt) => {
              retryCount++;
              console.log(
                `   ⚠️  Newsletter generation retry ${attempt}/3:`,
                error.message
              );
            },
          }
        );

        // Calculate quality score
        const qualityScore = calculateQualityScore(
          result,
          data.filteredArticles,
          data.themes
        );

        const duration = Date.now() - startTime;

        console.log(`✅ Step 4 complete: Newsletter generated in ${duration}ms`);
        console.log(`   📰 Title: ${result.title}`);
        console.log(`   📊 Quality Score: ${qualityScore}/100`);
        console.log(`   📝 Articles included: ${result.articles.length}`);

        return {
          ...data,
          newsletter: result,
          metrics: {
            ...data.metrics,
            step4Duration: duration,
            newsletterRetries: retryCount,
            qualityScore,
          },
        };
      } catch (error) {
          console.log('error', error)
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("❌ Step 4 failed:", err.message);
        throw err;
      }
    },
  })

  // ===========================================================================
  // STEP 5: FINALIZE AND RETURN
  // Calculates final metrics and returns the workflow output
  // Note: Database persistence will be added separately
  // ===========================================================================
  .andThen({
    id: "finalize",
    execute: async ({ data }) => {
      console.log("🎉 Step 5: Finalizing workflow...");

      const startTime = Date.now();

      // Calculate total execution time
      const totalExecutionTime =
        (data.metrics.step1Duration ?? 0) +
        (data.metrics.step2Duration ?? 0) +
        (data.metrics.step3Duration ?? 0) +
        (data.metrics.step4Duration ?? 0);

      // Calculate total LLM calls
      const totalLLMCalls =
        (data.metrics.filterLLMCalls ?? 0) +
        1 + // theme extraction
        1; // newsletter generation

      // Calculate total retries
      const totalRetries =
        (data.metrics.filterRetries ?? 0) +
        (data.metrics.themeExtractionRetries ?? 0) +
        (data.metrics.newsletterRetries ?? 0);

      // Estimate cost (rough estimate based on OpenAI GPT-4o-mini pricing)
      // Assuming ~500 tokens per filter call, ~2000 for theme, ~3000 for newsletter
      // GPT-4o-mini: $0.15 per 1M input tokens, $0.60 per 1M output tokens
      const estimatedCost =
        (data.metrics.filterLLMCalls ?? 0) * 0.0004 + // Filter calls (very cheap)
        0.0015 + // Theme extraction
        0.0025; // Newsletter generation

      const finalMetrics: WorkflowMetrics = {
        totalArticlesFetched: data.metrics.totalArticlesFetched,
        articlesFiltered: data.metrics.articlesFiltered,
        themesExtracted: data.metrics.themesExtracted,
        totalLLMCalls,
        totalRetries,
        executionTimeMs: totalExecutionTime,
        estimatedCostUsd: Number(estimatedCost.toFixed(4)),
      };

      // Generate unique workflow run ID
      const workflowRunId = `run_${Date.now()}_${Math.random().toString(36).substring(7)}`;

      // Determine status based on whether we have sufficient articles
      const status = data.insufficientArticles ? "insufficient_content" : "completed";
      const error = data.insufficientArticles
        ? `Insufficient relevant articles found: ${finalMetrics.articlesFiltered} (minimum: ${data.options?.minArticles ?? 5}). Unable to generate newsletter.`
        : undefined;

      const output = {
        workflowRunId,
        status: status as "completed" | "insufficient_content",
        newsletter: data.newsletter,
        metrics: finalMetrics,
        error,
      };

      const duration = Date.now() - startTime;

      console.log(`✅ Step 5 complete in ${duration}ms`);
      console.log("\n📊 === WORKFLOW SUMMARY ===");
      console.log(`   Run ID: ${workflowRunId}`);
      console.log(`   Status: ${output.status}`);
      if (data.insufficientArticles) {
        console.log(`   ⚠️  ${error}`);
      }
      console.log(`   Total Execution Time: ${finalMetrics.executionTimeMs}ms`);
      console.log(`   Articles Fetched: ${finalMetrics.totalArticlesFetched}`);
      console.log(`   Articles Filtered: ${finalMetrics.articlesFiltered}`);
      console.log(`   Themes Extracted: ${finalMetrics.themesExtracted}`);
      console.log(`   Total LLM Calls: ${finalMetrics.totalLLMCalls}`);
      console.log(`   Total Retries: ${finalMetrics.totalRetries}`);
      console.log(`   Estimated Cost: $${finalMetrics.estimatedCostUsd}`);
      if (!data.insufficientArticles) {
        console.log(`   Quality Score: ${data.metrics.qualityScore}/100`);
      }
      console.log("========================\n");

      return output;
    },
  });
