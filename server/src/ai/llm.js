/**
 * Minimal OpenAI-compatible chat client (works with Groq, OpenRouter, Gemini's
 * /v1beta/openai endpoint, Together, Ollama ...). Every call has a hard timeout and
 * a small circuit breaker, so a slow or failing provider can never stall the match:
 * callers always have a deterministic fallback.
 */
export function createLlm(cfg, log = console) {
  if (!cfg.llmEnabled) return null;

  let failures = 0;
  let openUntil = 0;
  let inFlight = 0;
  const MAX_IN_FLIGHT = 4;

  // LLM_TIMEOUT_MS is the floor for every call; callers may ask for longer (summaries)
  async function chat(messages, { maxTokens = 120, temperature = 0.4, timeoutMs = 0, json = false } = {}) {
    const limitMs = Math.max(timeoutMs, cfg.llmTimeoutMs);
    if (Date.now() < openUntil) throw new Error('llm circuit open');
    if (inFlight >= MAX_IN_FLIGHT) throw new Error('llm busy');
    inFlight += 1;
    try {
      const body = { model: cfg.llmModel, messages, max_tokens: maxTokens, temperature };
      if (json) body.response_format = { type: 'json_object' };
      const res = await fetch(`${cfg.llmBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.llmApiKey ? { authorization: `Bearer ${cfg.llmApiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(limitMs),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`llm http ${res.status}: ${text.slice(0, 200)}`);
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') throw new Error('llm returned no content');
      failures = 0;
      return stripThinking(content).trim();
    } catch (err) {
      failures += 1;
      if (failures >= 3) {
        openUntil = Date.now() + 30_000;
        failures = 0;
        log.warn?.(`[llm] 3 failures in a row, pausing llm calls for 30s (${err.message})`);
      }
      throw err;
    } finally {
      inFlight -= 1;
    }
  }

  async function json(messages, opts = {}) {
    const raw = await chat(messages, { ...opts, json: true });
    return parseJsonLoose(raw);
  }

  return { chat, json, model: cfg.llmModel };
}

// some open models wrap output in <think> blocks or code fences
export function stripThinking(text) {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```(?:json)?\s*|\s*```$/g, '');
}

export function parseJsonLoose(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('llm did not return json');
  }
}

/** All numbers that appear in a piece of text ("45/2" -> [45, 2], "3.4" -> [3.4]). */
export function numbersIn(text) {
  return (String(text).match(/\d+(?:\.\d+)?/g) || []).map(Number);
}

/**
 * Grounding check used by every AI feature: every number the model wrote must appear
 * in the facts we gave it. Small integers 1-3 written as part of phrases like
 * "3 highlights" are allowed via `extraAllowed`.
 */
export function numbersAreGrounded(text, facts, extraAllowed = []) {
  const allowed = new Set([...numbersIn(JSON.stringify(facts)), ...extraAllowed]);
  return numbersIn(text).every((n) => allowed.has(n));
}
