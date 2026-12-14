import { expect } from "vitest";

type Audit = { calls: unknown[]; cachePhase?: boolean; replay?: Array<{ prompt: string; system?: string; error?: string; raw: string; usage?: unknown }> };

// 실제 라우트가 소비하는 SDK 스트림을 그대로 관찰한다. 재생 모드에서는 공급자를 호출하지 않는다.
export function auditStreamText(sdk: typeof import("ai"), audit: Audit, replay = false) {
  return (options: Parameters<typeof sdk.streamText>[0]) => {
    if (audit.cachePhase) throw new Error("Cache re-read attempted a new provider call");
    if (audit.replay && audit.calls.length >= 45) throw new Error("Evaluation provider attempt cap reached");
    const entry = {
      model: typeof options.model === "string" ? options.model : options.model.modelId,
      system: options.system, prompt: options.prompt, raw: "", startedAt: Date.now(),
      durationMs: 0, error: null as string | null, usage: null as unknown,
    };
    audit.calls.push(entry);
    if (replay) {
      const captured = audit.replay?.shift();
      expect(captured?.prompt).toEqual(options.prompt);
      expect(captured?.system).toEqual(options.system);
      if (!captured || captured.error) throw new Error(captured?.error ?? "Missing captured response");
      entry.raw = captured.raw;
      entry.usage = captured.usage ?? {};
      return {
        stream: (async function* () {
          yield { type: "start-step" };
          yield { type: "text-delta", text: captured.raw };
          yield { type: "finish", finishReason: "stop", totalUsage: entry.usage };
        })(),
        usage: Promise.resolve(entry.usage),
      };
    }
    const result = sdk.streamText(options);
    return {
      get usage() { return result.usage; },
      stream: (async function* () {
        try {
          for await (const part of result.stream) {
            if (part.type === "text-delta") entry.raw += part.text;
            if (part.type === "error") entry.error = String(part.error);
            if (part.type === "finish") entry.usage = part.totalUsage;
            yield part;
          }
        } catch (error) {
          entry.error = String(error);
          throw error;
        } finally {
          entry.durationMs = Date.now() - entry.startedAt;
        }
      })(),
    };
  };
}
