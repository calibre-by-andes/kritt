import type { AppConfig } from "./config.ts";
import { mockExtract } from "./mock-extract.ts";
import { EXTRACTION_SYSTEM, extractionUser } from "./prompts.ts";
import type { ModelOp, Segment } from "./types.ts";

export type ExtractRequest = {
  tier: "fast" | "strong";
  language: string;
  offerNotes: string;
  items: { id: string; field: string; text: string; label: string; quote_ids: string[] }[];
  earlier: { id: string; speaker: string; text: string }[];
  fresh: Segment[];
};

export type ExtractResponse = {
  adapter: "mock" | "claude";
  ops: ModelOp[];
  error?: string;
};

export interface Llm {
  name: "mock" | "claude";
  extract(input: ExtractRequest): Promise<ExtractResponse>;
}

const PATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    ops: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          op: {
            type: "string",
            enum: [
              "add_item",
              "update_item",
              "raise_label",
              "lower_label",
              "retract_item",
              "flag_contradiction",
              "raise_matching",
              "retract_matching",
              "suggest_questions",
            ],
          },
          field: { type: "string" },
          fields: { type: "array", items: { type: "string" } },
          text: { type: "string" },
          label: { type: "string" },
          to: { type: "string" },
          confidence: { type: "number" },
          quote_ids: { type: "array", items: { type: "string" } },
          quote: { type: "string" },
          speaker: { type: "string" },
          reason: { type: "string" },
          item_id: { type: "string" },
          item_ids: { type: "array", items: { type: "string" } },
          targets: { type: "string" },
          client_text: { type: "string" },
          items: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                type: { type: "string" },
                text: { type: "string" },
                targets: { type: "string" },
              },
              required: ["type", "text"],
            },
          },
        },
        required: ["op"],
      },
    },
  },
  required: ["ops"],
} as const;

export function createLlm(config: AppConfig): Llm {
  if (!config.anthropicKey) return new MockLlm();
  return new ClaudeLlm(config);
}

class MockLlm implements Llm {
  name = "mock" as const;
  async extract(input: ExtractRequest): Promise<ExtractResponse> {
    return { adapter: "mock", ops: mockExtract(input.fresh) };
  }
}

class ClaudeLlm implements Llm {
  name = "claude" as const;
  constructor(private config: AppConfig) {}

  async extract(input: ExtractRequest): Promise<ExtractResponse> {
    const model = input.tier === "strong" ? this.config.modelStrong : this.config.modelFast;
    const effort = input.tier === "strong" ? "medium" : "low";
    const user = extractionUser({
      language: input.language,
      offerNotes: input.offerNotes,
      items: input.items,
      window: input.earlier,
      fresh: input.fresh.map((segment) => ({
        id: segment.id,
        speaker: segment.speaker,
        start_ms: segment.start_ms,
        text: segment.text,
      })),
    });
    try {
      const timeoutMs = input.tier === "strong" ? (this.config.extractStrongTimeoutMs || this.config.extractTimeoutMs) : this.config.extractTimeoutMs;
      const ops = await this.call(model, effort, user, true, timeoutMs);
      return { adapter: "claude", ops };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Claude request failed";
      return { adapter: "claude", ops: [], error: message };
    }
  }

  private async call(model: string, effort: string, user: string, withConfig: boolean, timeoutMs: number): Promise<ModelOp[]> {
    const body: Record<string, unknown> = {
      model,
      max_tokens: 8000,
      system: [{ type: "text", text: EXTRACTION_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [
        {
          name: "apply_board_patch",
          description: "Replace the whiteboard with a list of sourced changes. Always call this tool.",
          input_schema: PATCH_SCHEMA,
        },
      ],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: `${user}\n\nCall apply_board_patch now.` }],
    };
    if (withConfig) {
      body.output_config = { effort };
      body.thinking = { type: "between_tools" };
    }
    // No strict tool schema: Anthropic rejects this schema as "too complex" with strict on, after a long wait.
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        "x-api-key": this.config.anthropicKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 600);
      if (withConfig && response.status === 400 && /output_config|thinking|between_tools|effort/i.test(detail)) {
        return this.call(model, effort, user, false, timeoutMs);
      }
      throw new Error(`Claude ${response.status}: ${detail}`);
    }
    const payload = (await response.json()) as {
      content?: { type: string; name?: string; input?: { ops?: ModelOp[] } }[];
    };
    const tool = (payload.content ?? []).find((block) => block.type === "tool_use" && block.name === "apply_board_patch");
    if (!tool?.input?.ops) throw new Error("Claude did not call apply_board_patch");
    return tool.input.ops;
  }
}
