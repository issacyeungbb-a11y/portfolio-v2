import { Timestamp } from "firebase-admin/firestore";
import { resolveReportMonth } from "../src/lib/reportV2/period.js";
class ReportV2Error extends Error {
  status;
  constructor(message, status = 400) {
    super(message);
    this.name = "ReportV2Error";
    this.status = status;
  }
}
const reportPortfolioRef = (db) => db.collection("portfolio").doc("app");
const text = (value) => typeof value === "string" && value.trim() ? value.trim() : null;
const numeric = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
const instant = (value) => value instanceof Timestamp ? value.toDate().toISOString() : text(value);
const rows = (query) => query.docs.map((entry) => ({ ...entry.data(), id: entry.id }));
function parseMonth(month, now) {
  try {
    return resolveReportMonth(month, now);
  } catch (error) {
    throw new ReportV2Error(error instanceof Error ? error.message : "\u5831\u544A\u6708\u4EFD\u7121\u6548\u3002");
  }
}
export {
  ReportV2Error,
  instant,
  numeric,
  parseMonth,
  reportPortfolioRef,
  rows,
  text
};
