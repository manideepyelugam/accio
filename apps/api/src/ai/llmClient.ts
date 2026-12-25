export interface LlmGenerateOptions {
  systemInstruction: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface LlmClient {
  readonly enabled: boolean;
  generate(options: LlmGenerateOptions): Promise<string | null>;
}

/**
 * Lightweight Gemini REST client using Node 22 built-in fetch.
 * Gracefully disables itself when GEMINI_API_KEY is not configured.
 */
export class GeminiClient implements LlmClient {
  readonly enabled: boolean;

  constructor(
    private readonly apiKey?: string,
    private readonly model: string = "gemini-2.0-flash"
  ) {
    this.enabled = Boolean(apiKey && apiKey.trim().length > 0);
  }

  async generate(options: LlmGenerateOptions): Promise<string | null> {
    if (!this.enabled || !this.apiKey) return null;

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      options.timeoutMs ?? 5000
    );

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        this.model
      )}:generateContent?key=${encodeURIComponent(this.apiKey.trim())}`;

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: options.systemInstruction }],
          },
          contents: [
            {
              role: "user",
              parts: [{ text: options.prompt }],
            },
          ],
          generationConfig: {
            temperature: options.temperature ?? 0.2,
            maxOutputTokens: options.maxOutputTokens ?? 180,
          },
        }),
      });

      if (!response.ok) {
        return null;
      }

      const data = (await response.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ text?: string }>;
          };
        }>;
      };
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      return text && text.length > 0 ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
