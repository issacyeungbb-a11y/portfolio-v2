import { previewChanges } from "./revisionDiff.js";
const INCOMPLETE = "\u6700\u65B0\u8CC7\u6599\u4E0D\u5B8C\u6574\uFF0C\u672A\u80FD\u7B97\u51FA\u5DEE\u7570\u3002";
function regenerationGate({ sessions, saved, month, open, review }) {
  if (sessions.status !== "ready") return { status: "unknown", error: sessions.status === "error" ? sessions.error ?? "\u672A\u80FD\u8B80\u53D6\u5DF2\u4FDD\u5B58\u7684\u6708\u5831\u3002" : null };
  if (!saved) return { status: "first" };
  if (!open) return { status: "closed" };
  if (review.busy) return { status: "loading" };
  if (review.error) return { status: "failed", error: review.error };
  if (review.view?.monthKey !== month) return { status: "loading" };
  try {
    return { status: "ready", changes: previewChanges(saved.id, saved.facts, review.view.facts) };
  } catch {
    return { status: "failed", error: INCOMPLETE };
  }
}
function canStartGeneration(gate, confirmed) {
  return gate.status === "first" || gate.status === "ready" && confirmed;
}
export {
  canStartGeneration,
  regenerationGate
};
