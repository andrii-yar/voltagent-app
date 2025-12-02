import { generateObject } from "ai";
import { openai } from "@ai-sdk/openai";
import { anthropic } from "@ai-sdk/anthropic";
import type { z } from "zod";

/**
 * LLM Provider Fallback Utility
 *
 * This utility provides automatic fallback from OpenAI to Claude
 * when rate limits or quota errors are encountered.
 *
 * Features:
 * - Primary: OpenAI GPT-4o-mini (cheap, fast, reliable)
 * - Fallback: Claude 3.5 Haiku (when OpenAI fails with 429)
 * - Automatic detection of rate limit errors
 * - Logging of which provider was used
 */

/**
 * Interface for generateObject parameters
 */
interface GenerateObjectParams<T> {
  schema: z.ZodType<T>;
  prompt: string;
}

/**
 * Check if an error is a rate limit or quota error from OpenAI
 *
 * @param error - The error to check
 * @returns True if the error is a rate limit/quota error
 */
function isOpenAIRateLimitError(error: Error): boolean {
  const message = error.message.toLowerCase();
  return (
    message.includes("429") ||
    message.includes("rate limit") ||
    message.includes("quota") ||
    message.includes("exceeded your current quota") ||
    message.includes("too many requests")
  );
}

/**
 * Generate an object using LLM with automatic fallback from OpenAI to Claude
 *
 * This function attempts to use OpenAI (GPT-4o-mini) first. If OpenAI returns
 * a rate limit error (429), it automatically falls back to Claude (3.5 Haiku).
 *
 * @param params - Generation parameters (schema and prompt)
 * @returns Promise resolving to the generated object
 * @throws Error if both providers fail
 *
 * @example
 * ```typescript
 * const result = await generateObjectWithFallback({
 *   schema: articleFilterResultSchema,
 *   prompt: "Analyze this article...",
 * });
 * ```
 */
export async function generateObjectWithFallback<T>(
  params: GenerateObjectParams<T>
): Promise<T> {
  const { schema, prompt } = params;

  // Try OpenAI first (primary provider)
  try {
    console.log("   🤖 Using OpenAI (GPT-4o-mini)...");

    const response = await generateObject({
      model: openai("gpt-4o-mini"),
      schema,
      prompt,
    });

    return response.object;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));

    // Check if it's a rate limit error
    if (isOpenAIRateLimitError(err)) {
      console.log(
        "   ⚠️  OpenAI rate limit reached, falling back to Claude..."
      );

      // Fallback to Claude (3.5 Haiku)
      try {
        console.log("   🔄 Using Claude (3.5 Haiku)...");

        const response = await generateObject({
          model: anthropic("claude-3-5-haiku-20241022"),
          schema,
          prompt,
        });

        console.log("   ✅ Successfully used Claude fallback");

        return response.object;
      } catch (claudeError) {
        const claudeErr =
          claudeError instanceof Error
            ? claudeError
            : new Error(String(claudeError));

        console.error("   ❌ Claude fallback also failed:", claudeErr.message);

        // If Claude also fails, throw an error with both messages
        throw new Error(
          `Both AI providers failed. OpenAI: ${err.message}, Claude: ${claudeErr.message}`
        );
      }
    }

    // If it's not a rate limit error, re-throw the original error
    throw err;
  }
}

/**
 * Check if fallback is configured
 *
 * @returns True if both OpenAI and Claude API keys are available
 */
export function isFallbackAvailable(): boolean {
  return !!(process.env.OPENAI_API_KEY && process.env.ANTHROPIC_API_KEY);
}
