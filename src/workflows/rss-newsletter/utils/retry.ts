import { RetryExhaustedError } from "../types";

/**
 * Retry Utility with Exponential Backoff
 *
 * This utility provides robust retry logic for handling transient failures
 * in network requests, API calls, and other operations that may fail temporarily.
 *
 * Features:
 * - Exponential backoff with configurable base and multiplier
 * - Jitter (randomness) to prevent thundering herd problem
 * - Maximum delay cap to prevent infinite waits
 * - Customizable retry conditions based on error types
 * - Detailed logging of retry attempts
 */

/**
 * Configuration for retry behavior
 */
export interface RetryConfig {
  /**
   * Maximum number of retry attempts (including the initial attempt)
   * @default 3
   */
  maxAttempts?: number;

  /**
   * Base delay in milliseconds before the first retry
   * @default 2000 (2 seconds)
   */
  baseDelay?: number;

  /**
   * Maximum delay in milliseconds (cap for exponential backoff)
   * @default 16000 (16 seconds)
   */
  maxDelay?: number;

  /**
   * Exponential base multiplier for calculating delays
   * Delay formula: baseDelay * (exponentialBase ^ attemptNumber)
   * @default 2
   */
  exponentialBase?: number;

  /**
   * Add random jitter to delays to prevent thundering herd
   * When enabled, adds ±20% randomness to each delay
   * @default true
   */
  jitter?: boolean;

  /**
   * Custom function to determine if an error should trigger a retry
   * Return true to retry, false to fail immediately
   * @default Always retry
   */
  shouldRetry?: (error: Error, attempt: number) => boolean;

  /**
   * Callback invoked before each retry attempt
   * Useful for logging or cleanup operations
   */
  onRetry?: (error: Error, attempt: number, delay: number) => void;
}

/**
 * Default retry configuration
 * Matches the design specifications for aggressive retry behavior
 */
const DEFAULT_CONFIG: Required<Omit<RetryConfig, "shouldRetry" | "onRetry">> = {
  maxAttempts: 3,
  baseDelay: 2000,
  maxDelay: 16000,
  exponentialBase: 2,
  jitter: true,
};

/**
 * Calculate the delay for a specific retry attempt using exponential backoff
 *
 * @param attempt - The current attempt number (0-indexed)
 * @param config - Retry configuration
 * @returns Delay in milliseconds
 */
function calculateDelay(
  attempt: number,
  config: Required<Omit<RetryConfig, "shouldRetry" | "onRetry">>
): number {
  // Calculate exponential delay: baseDelay * (exponentialBase ^ attempt)
  // Example with defaults: 2000 * (2 ^ 0) = 2000ms, 2000 * (2 ^ 1) = 4000ms, 2000 * (2 ^ 2) = 8000ms
  let delay = config.baseDelay * Math.pow(config.exponentialBase, attempt);

  // Cap the delay at maxDelay to prevent excessive waits
  delay = Math.min(delay, config.maxDelay);

  // Add jitter (±20% randomness) if enabled
  // This helps prevent multiple clients from retrying at exactly the same time (thundering herd)
  if (config.jitter) {
    const jitterAmount = delay * 0.2; // 20% of the delay
    const randomJitter = Math.random() * jitterAmount * 2 - jitterAmount; // Random value between -20% and +20%
    delay = Math.max(0, delay + randomJitter);
  }

  return Math.floor(delay);
}

/**
 * Sleep for a specified duration
 *
 * @param ms - Duration in milliseconds
 * @returns Promise that resolves after the delay
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Execute a function with retry logic and exponential backoff
 *
 * This function wraps any async operation and automatically retries it
 * on failure according to the provided configuration.
 *
 * @param fn - Async function to execute
 * @param config - Retry configuration
 * @returns Promise that resolves with the function's result
 * @throws RetryExhaustedError if all retry attempts fail
 *
 * @example
 * ```typescript
 * // Retry a network request with default configuration
 * const data = await withRetry(async () => {
 *   const response = await fetch('https://api.example.com/data');
 *   if (!response.ok) throw new Error('Request failed');
 *   return response.json();
 * });
 *
 * // Custom retry logic for specific error types
 * const result = await withRetry(
 *   async () => callApi(),
 *   {
 *     maxAttempts: 5,
 *     shouldRetry: (error) => {
 *       // Only retry on rate limit errors
 *       return error.message.includes('429') || error.message.includes('rate limit');
 *     },
 *     onRetry: (error, attempt, delay) => {
 *       console.log(`Retrying after ${delay}ms (attempt ${attempt}):`, error.message);
 *     }
 *   }
 * );
 * ```
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  config: RetryConfig = {}
): Promise<T> {
  // Merge user config with defaults
  const fullConfig = { ...DEFAULT_CONFIG, ...config };

  let lastError: Error | undefined;

  // Attempt the operation up to maxAttempts times
  for (let attempt = 0; attempt < fullConfig.maxAttempts; attempt++) {
    try {
      // Execute the function
      const result = await fn();
      return result; // Success! Return the result
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      // Check if this is the last attempt
      const isLastAttempt = attempt === fullConfig.maxAttempts - 1;

      // Check if we should retry this error
      const shouldRetry = config.shouldRetry
        ? config.shouldRetry(lastError, attempt + 1)
        : true;

      // If this is the last attempt or we shouldn't retry, throw the error
      if (isLastAttempt || !shouldRetry) {
        throw new RetryExhaustedError(
          `Operation failed after ${attempt + 1} attempts: ${lastError.message}`,
          attempt + 1,
          lastError
        );
      }

      // Calculate delay for this retry attempt
      const delay = calculateDelay(attempt, fullConfig);

      // Invoke onRetry callback if provided
      if (config.onRetry) {
        config.onRetry(lastError, attempt + 1, delay);
      }

      // Log the retry attempt
      console.log(
        `Retry attempt ${attempt + 1}/${fullConfig.maxAttempts} after ${delay}ms:`,
        lastError.message
      );

      // Wait before retrying
      await sleep(delay);
    }
  }

  // This should never be reached, but TypeScript needs it for type safety
  throw new RetryExhaustedError(
    `Operation failed after ${fullConfig.maxAttempts} attempts`,
    fullConfig.maxAttempts,
    lastError
  );
}

/**
 * Check if an error is a rate limit error
 * Useful for shouldRetry logic
 *
 * @param error - The error to check
 * @returns True if the error is a rate limit error
 */
export function isRateLimitError(error: Error): boolean {
  const message = error.message.toLowerCase();
  return (
    message.includes("429") ||
    message.includes("rate limit") ||
    message.includes("too many requests") ||
    message.includes("quota exceeded")
  );
}

/**
 * Check if an error is a network error
 * Useful for shouldRetry logic
 *
 * @param error - The error to check
 * @returns True if the error is a network error
 */
export function isNetworkError(error: Error): boolean {
  const message = error.message.toLowerCase();
  return (
    message.includes("timeout") ||
    message.includes("econnrefused") ||
    message.includes("enotfound") ||
    message.includes("network") ||
    message.includes("fetch failed") ||
    message.includes("connection")
  );
}

/**
 * Check if an error is an AI SDK schema validation error
 * These errors occur when the LLM output doesn't match the expected Zod schema
 * Unlike semantic validation errors, these CAN be fixed by retrying since LLMs are non-deterministic
 *
 * @param error - The error to check
 * @returns True if the error is an AI SDK schema validation error
 */
export function isAISchemaValidationError(error: Error): boolean {
  const message = error.message.toLowerCase();
  return (
    message.includes("response did not match schema") ||
    message.includes("type validation failed") ||
    error.name === "AI_TypeValidationError" ||
    error.name === "AI_NoObjectGeneratedError"
  );
}
