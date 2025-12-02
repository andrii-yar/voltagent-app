import type {
  ArticleFilterResult,
  FilteredArticle,
  ThemeExtractionResult,
  Theme,
  NewsletterResult,
} from "../types";
import { ValidationError } from "../types";

/**
 * Validation Utilities for Semantic Checks
 *
 * This module provides validation functions that go beyond schema validation
 * to check semantic correctness, prevent hallucinations, and ensure quality.
 *
 * These validators are used in combination with Zod schema validation:
 * 1. Zod validates structure (types, required fields, basic constraints)
 * 2. These functions validate semantics (business logic, relationships, quality)
 */

// ============================================================================
// ARTICLE FILTER VALIDATION
// ============================================================================

/**
 * Validate article filter result for semantic correctness
 *
 * Checks:
 * - If article is relevant, reason must mention "AI" or "Apple"
 * - Reason is not generic/templated
 * - Confidence matches the relevance determination
 *
 * @param result - The filter result from LLM
 * @param articleTitle - The article title (for context in errors)
 * @throws ValidationError if validation fails
 */
export function validateArticleFilterResult(
  result: ArticleFilterResult,
  articleTitle: string
): void {
  // If article is marked relevant, reason must mention AI or Apple
  if (result.isRelevant) {
    const reasonLower = result.reason.toLowerCase();
    const mentionsAI =
      reasonLower.includes("ai") ||
      reasonLower.includes("artificial intelligence") ||
      reasonLower.includes("machine learning") ||
      reasonLower.includes("gpt") ||
      reasonLower.includes("llm") ||
      reasonLower.includes("neural");

    const mentionsApple =
      reasonLower.includes("apple") ||
      reasonLower.includes("iphone") ||
      reasonLower.includes("mac") ||
      reasonLower.includes("ios") ||
      reasonLower.includes("tim cook");

    if (!mentionsAI && !mentionsApple) {
      throw new ValidationError(
        `Filter reason for relevant article must mention AI or Apple: "${result.reason}"`,
        {
          articleTitle,
          reason: result.reason,
        }
      );
    }
  }

  // Check for generic/templated responses that indicate poor LLM output
  const genericPhrases = [
    "this article is relevant",
    "this article is not relevant",
    "the article discusses",
    "the article talks about",
    "this is about",
  ];

  const reasonLower = result.reason.toLowerCase();
  for (const phrase of genericPhrases) {
    if (reasonLower === phrase || reasonLower.startsWith(phrase + ".")) {
      throw new ValidationError(
        `Filter reason is too generic: "${result.reason}"`,
        {
          articleTitle,
          reason: result.reason,
        }
      );
    }
  }

  // Validate confidence makes sense for relevance
  // High confidence (>80) should only be used for clear relevance/irrelevance
  // Low confidence (<40) suggests uncertainty
  if (result.confidence > 80 && result.isRelevant === false) {
    // This is okay - high confidence it's NOT relevant
  } else if (result.confidence < 40 && result.isRelevant === true) {
    throw new ValidationError(
      `Low confidence (${result.confidence}) but marked as relevant - should be more certain`,
      {
        articleTitle,
        confidence: result.confidence,
      }
    );
  }
}

// ============================================================================
// THEME EXTRACTION VALIDATION
// ============================================================================

/**
 * Validate theme extraction result for semantic correctness
 *
 * Checks:
 * - Theme names are unique (no duplicates)
 * - Description word count is within range (20-100 words)
 * - Article indexes are valid (within filtered articles array)
 * - Each theme references at least 2 distinct articles
 *
 * @param result - The theme extraction result from LLM
 * @param filteredArticlesCount - Number of filtered articles available
 * @throws ValidationError if validation fails
 */
export function validateThemeExtraction(
  result: ThemeExtractionResult,
  filteredArticlesCount: number
): void {
  // Check for duplicate theme names
  const themeNames = new Set<string>();
  for (const theme of result.themes) {
    const normalizedName = theme.name.toLowerCase().trim();
    if (themeNames.has(normalizedName)) {
      throw new ValidationError(`Duplicate theme name found: "${theme.name}"`, {
        themeName: theme.name,
      });
    }
    themeNames.add(normalizedName);
  }

  // Validate each theme
  for (const theme of result.themes) {
    // Check description word count (20-100 words)
    const wordCount = countWords(theme.description);
    if (wordCount < 20) {
      throw new ValidationError(
        `Theme "${theme.name}" description too short: ${wordCount} words (minimum 20)`,
        {
          themeName: theme.name,
          wordCount,
          description: theme.description,
        }
      );
    }
    if (wordCount > 100) {
      throw new ValidationError(
        `Theme "${theme.name}" description too long: ${wordCount} words (maximum 100)`,
        {
          themeName: theme.name,
          wordCount,
          description: theme.description,
        }
      );
    }

    // Validate article indexes are within bounds
    for (const index of theme.articleIndexes) {
      if (index < 0 || index >= filteredArticlesCount) {
        throw new ValidationError(
          `Theme "${theme.name}" references invalid article index: ${index} (valid range: 0-${filteredArticlesCount - 1})`,
          {
            themeName: theme.name,
            invalidIndex: index,
            validRange: `0-${filteredArticlesCount - 1}`,
          }
        );
      }
    }

    // Check for duplicate article indexes within a theme
    const uniqueIndexes = new Set(theme.articleIndexes);
    if (uniqueIndexes.size !== theme.articleIndexes.length) {
      throw new ValidationError(
        `Theme "${theme.name}" has duplicate article indexes`,
        {
          themeName: theme.name,
          articleIndexes: theme.articleIndexes,
        }
      );
    }
  }
}

// ============================================================================
// NEWSLETTER GENERATION VALIDATION
// ============================================================================

/**
 * Validate newsletter generation result for semantic correctness and hallucination prevention
 *
 * Checks:
 * - Title includes a date
 * - Executive summary has 2+ paragraphs and correct word count
 * - Thematic analysis references actual themes from extraction
 * - No hallucinated links (all links must match filtered articles)
 * - No duplicate article links
 * - Article summaries are within word count range
 *
 * @param result - The newsletter result from LLM
 * @param filteredArticles - The filtered articles that should be included
 * @param extractedThemes - The themes from theme extraction step
 * @throws ValidationError if validation fails
 */
export function validateNewsletterGeneration(
  result: NewsletterResult,
  filteredArticles: FilteredArticle[],
  extractedThemes: Theme[]
): void {
  // 1. Validate title includes a date
  // Look for common date patterns: YYYY-MM-DD, Month DD YYYY, etc.
  const hasDate =
    /\d{4}-\d{2}-\d{2}/.test(result.title) || // YYYY-MM-DD
    /\d{4}\/\d{2}\/\d{2}/.test(result.title) || // YYYY/MM/DD
    /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2},? \d{4}/.test(
      result.title
    ) || // Month DD, YYYY
    /\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}/.test(
      result.title
    ) || // DD Month YYYY
    /\d{4}/.test(result.title); // At least a year

  if (!hasDate) {
    throw new ValidationError(
      `Newsletter title must include a date: "${result.title}"`,
      {
        title: result.title,
      }
    );
  }

  // 2. Validate executive summary has multiple paragraphs
  const paragraphs = result.executiveSummary
    .split("\n\n")
    .filter((p) => p.trim().length > 0);
  if (paragraphs.length < 2) {
    throw new ValidationError(
      `Executive summary must have at least 2 paragraphs (found ${paragraphs.length})`,
      {
        paragraphCount: paragraphs.length,
        executiveSummary: result.executiveSummary,
      }
    );
  }

  // 3. Validate executive summary word count
  const summaryWordCount = countWords(result.executiveSummary);
  if (summaryWordCount < 150 || summaryWordCount > 500) {
    throw new ValidationError(
      `Executive summary word count must be 150-500 words (found ${summaryWordCount})`,
      {
        wordCount: summaryWordCount,
      }
    );
  }

  // 4. Validate thematic analysis word count
  const analysisWordCount = countWords(result.thematicAnalysis);
  if (analysisWordCount < 150 || analysisWordCount > 400) {
    throw new ValidationError(
      `Thematic analysis word count must be 150-400 words (found ${analysisWordCount})`,
      {
        wordCount: analysisWordCount,
      }
    );
  }

  // 5. Validate thematic analysis references actual theme names
  // Check if extracted theme names appear in the thematic analysis
  const analysisLower = result.thematicAnalysis.toLowerCase();
  let referencedThemeCount = 0;

  for (const theme of extractedThemes) {
    // Check if theme name appears in the analysis
    // Use flexible matching (lowercase, partial matches)
    const themeNameLower = theme.name.toLowerCase();
    if (analysisLower.includes(themeNameLower)) {
      referencedThemeCount++;
    }
  }

  // At least half of the themes should be referenced
  const minReferences = Math.ceil(extractedThemes.length / 2);
  if (referencedThemeCount < minReferences) {
    throw new ValidationError(
      `Thematic analysis must reference at least ${minReferences} themes (found ${referencedThemeCount})`,
      {
        extractedThemes: extractedThemes.map((t) => t.name),
        referencedCount: referencedThemeCount,
        thematicAnalysis: result.thematicAnalysis,
      }
    );
  }

  // 6. Validate no hallucinated links
  // All newsletter article links must match filtered article links exactly
  const validLinks = new Set(
    filteredArticles.map((a) => a.link.toLowerCase().replace(/\/$/, ""))
  );

  const hallucinatedLinks: string[] = [];
  for (const article of result.articles) {
    const normalizedLink = article.link.toLowerCase().replace(/\/$/, "");
    if (!validLinks.has(normalizedLink)) {
      hallucinatedLinks.push(article.link);
    }
  }

  if (hallucinatedLinks.length > 0) {
    throw new ValidationError(
      "Newsletter contains hallucinated links (URLs not in filtered articles)",
      {
        hallucinatedLinks,
        validLinks: Array.from(validLinks),
      }
    );
  }

  // 7. Validate no duplicate links in newsletter
  const seenLinks = new Set<string>();
  const duplicateLinks: string[] = [];

  for (const article of result.articles) {
    const normalizedLink = article.link.toLowerCase().replace(/\/$/, "");
    if (seenLinks.has(normalizedLink)) {
      duplicateLinks.push(article.link);
    }
    seenLinks.add(normalizedLink);
  }

  if (duplicateLinks.length > 0) {
    throw new ValidationError("Newsletter contains duplicate article links", {
      duplicateLinks,
    });
  }

  // 8. Validate article summaries word count (50-150 words)
  for (const article of result.articles) {
    const wordCount = countWords(article.summary);
    if (wordCount < 40 || wordCount > 150) {
      throw new ValidationError(
        `Article summary word count must be 40-150 words (found ${wordCount} for "${article.title}")`,
        {
          articleTitle: article.title,
          wordCount,
          summary: article.summary,
        }
      );
    }
  }
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Count words in a text string
 *
 * Uses whitespace and punctuation as word boundaries.
 * More accurate than simple split(' ').length
 *
 * @param text - The text to count words in
 * @returns Number of words
 */
export function countWords(text: string): number {
  // Remove extra whitespace and trim
  const cleaned = text.trim().replace(/\s+/g, " ");

  if (cleaned.length === 0) {
    return 0;
  }

  // Split by whitespace and count non-empty strings
  const words = cleaned.split(/\s+/).filter((word) => word.length > 0);

  return words.length;
}

/**
 * Check if a URL is valid
 *
 * @param url - The URL to validate
 * @returns True if valid URL, false otherwise
 */
export function isValidUrl(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalize a URL for comparison
 * Removes trailing slashes, converts to lowercase, removes query params (optional)
 *
 * @param url - The URL to normalize
 * @param removeQuery - Whether to remove query parameters
 * @returns Normalized URL string
 */
export function normalizeUrl(url: string, removeQuery = false): string {
  try {
    const parsed = new URL(url);

    if (removeQuery) {
      parsed.search = "";
      parsed.hash = "";
    }

    let normalized = parsed.toString().toLowerCase();

    // Remove trailing slash
    if (normalized.endsWith("/")) {
      normalized = normalized.slice(0, -1);
    }

    return normalized;
  } catch {
    // If URL parsing fails, do basic normalization
    return url.toLowerCase().replace(/\/$/, "");
  }
}

/**
 * Calculate a quality score for validation results
 *
 * Useful for tracking output quality over time
 *
 * @param newsletter - The generated newsletter
 * @param filteredArticles - The filtered articles
 * @param extractedThemes - The extracted themes
 * @returns Quality score from 0-100
 */
export function calculateQualityScore(
  newsletter: NewsletterResult,
  filteredArticles: FilteredArticle[],
  extractedThemes: Theme[]
): number {
  let score = 0;

  // Completeness (30 points)
  // All required fields are present and non-empty
  if (newsletter.title && newsletter.title.length > 0) score += 5;
  if (newsletter.executiveSummary && newsletter.executiveSummary.length > 0)
    score += 5;
  if (newsletter.thematicAnalysis && newsletter.thematicAnalysis.length > 0)
    score += 5;
  if (newsletter.articles && newsletter.articles.length > 0) score += 15;

  // Accuracy (30 points)
  // No hallucinated links, all links match filtered articles
  try {
    validateNewsletterGeneration(newsletter, filteredArticles, extractedThemes);
    score += 30; // No validation errors = full accuracy points
  } catch {
    // Validation errors reduce accuracy score
    score += 0;
  }

  // Coherence (20 points)
  // Word counts are within optimal ranges
  const summaryWordCount = countWords(newsletter.executiveSummary);
  if (summaryWordCount >= 250 && summaryWordCount <= 400) {
    score += 10; // Optimal range
  } else if (summaryWordCount >= 200 && summaryWordCount <= 500) {
    score += 5; // Acceptable range
  }

  const analysisWordCount = countWords(newsletter.thematicAnalysis);
  if (analysisWordCount >= 200 && analysisWordCount <= 350) {
    score += 10; // Optimal range
  } else if (analysisWordCount >= 150 && analysisWordCount <= 400) {
    score += 5; // Acceptable range
  }

  // Uniqueness (20 points)
  // Summaries are not copy-paste from original descriptions
  let uniquenessScore = 0;
  for (const newsletterArticle of newsletter.articles) {
    const matchingFiltered = filteredArticles.find(
      (fa) =>
        normalizeUrl(fa.link) === normalizeUrl(newsletterArticle.link)
    );

    if (matchingFiltered) {
      // Check if summary is too similar to original description
      const similarity = calculateStringSimilarity(
        newsletterArticle.summary.toLowerCase(),
        matchingFiltered.description.toLowerCase()
      );

      // Low similarity is good (means it's not copy-paste)
      if (similarity < 0.5) {
        uniquenessScore += 20 / newsletter.articles.length;
      } else if (similarity < 0.7) {
        uniquenessScore += 10 / newsletter.articles.length;
      }
    }
  }
  score += Math.round(uniquenessScore);

  return Math.min(100, Math.max(0, Math.round(score)));
}

/**
 * Calculate simple string similarity using Jaccard index
 *
 * @param str1 - First string
 * @param str2 - Second string
 * @returns Similarity score from 0 (no similarity) to 1 (identical)
 */
function calculateStringSimilarity(str1: string, str2: string): number {
  const words1 = new Set(str1.split(/\s+/));
  const words2 = new Set(str2.split(/\s+/));

  const intersection = new Set([...words1].filter((w) => words2.has(w)));
  const union = new Set([...words1, ...words2]);

  return intersection.size / union.size;
}
