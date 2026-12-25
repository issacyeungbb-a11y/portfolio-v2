/**
 * 私隱測試以文字比對尋找模擬持股量等短數字；查詢時間的毫秒有機會剛好相同而誤報。
 * 只移除確屬本次查詢期間的時間戳，其他任何數字及時間均原樣保留，檢查範圍不變。
 */
export const withoutQueryTime = (text: string, startedAt: number) => text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (at) => {
  const time = Date.parse(at);
  return time >= startedAt && time <= Date.now() ? '（查詢時間）' : at;
});
