# Article Cache Usage Guide

The RSS Newsletter workflow now supports caching of article filter results to optimize LLM API costs and execution speed.

## What Gets Cached?

- **Article filter results**: LLM analysis determining if an article is relevant to "AI and Apple" topics
- **Cache TTL**: 7 days (automatically expires stale entries)
- **Cache storage**: SQLite database at `.voltagent/newsletter.db`

## Benefits

- **Cost savings**: Avoid re-analyzing the same articles across workflow runs
- **Speed**: Cache lookups are instant vs 1-3 second LLM calls
- **Progressive fetching synergy**: When fetching 20→30→40 articles, overlapping articles use cache

## How to Control Caching

### Enable Cache (Default)

When you trigger the workflow without options, caching is **enabled by default**:

```typescript
// Via API
POST /api/workflows/rssNewsletterWorkflow
{
  // No options = cache enabled by default
}
```

Or explicitly enable it:

```typescript
POST /api/workflows/rssNewsletterWorkflow
{
  "useCache": true
}
```

### Disable Cache

To force fresh LLM analysis for all articles:

```typescript
POST /api/workflows/rssNewsletterWorkflow
{
  "useCache": false
}
```

### Combined with Other Options

You can combine `useCache` with other workflow options:

```typescript
POST /api/workflows/rssNewsletterWorkflow
{
  "minArticles": 5,
  "maxArticles": 50,
  "confidenceThreshold": 70,
  "useCache": true  // or false
}
```

## Workflow Output

The workflow logs will show cache status:

**When cache is enabled:**
```
✅ Step 2 complete: 6/20 articles passed filter in 10828ms
   📊 Fetch attempts: 1, LLM calls: 10, Retries: 0
   💾 Cache: 10 hits, 10 misses (50.0% hit rate)
   💯 Average confidence: 85.8
```

**When cache is disabled:**
```
✅ Step 2 complete: 6/20 articles passed filter in 15234ms
   📊 Fetch attempts: 1, LLM calls: 20, Retries: 0
   💾 Cache: disabled
   💯 Average confidence: 85.8
```

## Cache Behavior

### What Gets Cached
- ✅ **Successful validations only**: Only articles that pass both schema and semantic validation
- ✅ **Both relevant and irrelevant articles**: Reduces repeated analysis
- ✅ **All metadata**: Relevance, reason, confidence, topics

### What Doesn't Get Cached
- ❌ **Schema validation errors**: Invalid LLM outputs don't get cached
- ❌ **Semantic validation failures**: Articles that fail validation checks
- ❌ **Rate limit errors**: Errors are retried, not cached

### Cache Hits Skip
- LLM API calls (instant response)
- Validation (already validated when first cached)
- Retry logic (validated results are trusted)

## Database Management

### Cache Location
```
.voltagent/newsletter.db
```

### Clear Cache
To start fresh (forces re-analysis of all articles):

```bash
rm .voltagent/newsletter.db
```

The database will be automatically recreated on next workflow run.

### Database Files
- `memory.db` (86KB) - VoltAgent system database - **DO NOT DELETE**
- `newsletter.db` - Newsletter workflow cache - Safe to delete

## When to Use Cache vs No Cache

### Use Cache (default) ✅
- Regular workflow runs
- Cost optimization important
- Articles from same time period (daily/weekly runs)
- Testing with known articles

### Disable Cache ❌
- Testing prompt changes (want fresh LLM responses)
- Debugging filter logic
- Comparing LLM providers
- After schema changes to validation rules

## Example Usage

### TypeScript/JavaScript

```typescript
import { VoltAgent } from "@voltagent/core";

// Trigger with cache enabled (default)
const result1 = await voltAgent.runWorkflow("rssNewsletterWorkflow", {});

// Trigger with cache disabled
const result2 = await voltAgent.runWorkflow("rssNewsletterWorkflow", {
  useCache: false
});

// Custom configuration with cache
const result3 = await voltAgent.runWorkflow("rssNewsletterWorkflow", {
  minArticles: 10,
  confidenceThreshold: 80,
  useCache: true
});
```

### cURL

```bash
# With cache (default)
curl -X POST http://localhost:3000/api/workflows/rssNewsletterWorkflow \
  -H "Content-Type: application/json"

# Without cache
curl -X POST http://localhost:3000/api/workflows/rssNewsletterWorkflow \
  -H "Content-Type: application/json" \
  -d '{"useCache": false}'

# With custom options
curl -X POST http://localhost:3000/api/workflows/rssNewsletterWorkflow \
  -H "Content-Type: application/json" \
  -d '{
    "minArticles": 10,
    "confidenceThreshold": 80,
    "useCache": true
  }'
```

## Cache Statistics

The workflow logs provide cache metrics:
- **Cache hits**: Number of articles served from cache
- **Cache misses**: Number of articles requiring LLM analysis
- **Hit rate**: Percentage of cache hits (hits / total * 100)

Example:
```
💾 Cache: 15 hits, 5 misses (75.0% hit rate)
```

This means 75% of articles were served from cache, saving 15 LLM API calls.
