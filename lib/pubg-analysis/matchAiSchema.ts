import { jsonSchema } from "ai";

const text = { type: "string" } as const;
const nullableId = { type: ["string", "null"] as ("string" | "null")[] };
const action = { icon: text, title: text, desc: text, actionCandidateId: nullableId, sceneId: nullableId };
const fields = {
  coach: text,
  signature: text,
  signatureSub: text,
  briefFeedback: { type: "array" as const, minItems: 3, maxItems: 3, items: text },
  briefFeedbackSceneIds: { type: "array" as const, minItems: 3, maxItems: 3, items: nullableId },
  finalVerdict: text,
  actionItems: {
    type: "array" as const, maxItems: 1,
    items: { type: "object" as const, properties: action, required: Object.keys(action), additionalProperties: false },
  },
};

export const matchAiSchema = jsonSchema({
  type: "object", properties: fields, required: Object.keys(fields), additionalProperties: false,
});

// 스트림 원문에는 서버가 직접 붙이는 백분위나 임의 필드를 허용하지 않는다.
export function isCompleteMatchOutput(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const nonEmpty = (item: unknown) => typeof item === "string" && item.trim().length > 0;
  const id = (item: unknown) => item === null || nonEmpty(item);
  return Object.keys(data).every(key => Object.hasOwn(fields, key))
    && [data.coach, data.signature, data.signatureSub, data.finalVerdict].every(nonEmpty)
    && Array.isArray(data.briefFeedback) && data.briefFeedback.length === 3 && data.briefFeedback.every(nonEmpty)
    && Array.isArray(data.briefFeedbackSceneIds) && data.briefFeedbackSceneIds.length === 3 && data.briefFeedbackSceneIds.every(id)
    && Array.isArray(data.actionItems) && data.actionItems.length <= 1
    && data.actionItems.every(item => item && typeof item === "object" && Object.keys(item).every(key => Object.hasOwn(action, key))
      && [item.icon, item.title, item.desc].every(nonEmpty) && id(item.actionCandidateId) && id(item.sceneId));
}
