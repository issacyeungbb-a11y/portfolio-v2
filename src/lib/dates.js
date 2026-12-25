const HONG_KONG_DATE_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Hong_Kong",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});
function getHongKongDateKey(date = /* @__PURE__ */ new Date()) {
  return HONG_KONG_DATE_KEY_FORMATTER.format(date);
}
export {
  getHongKongDateKey
};
