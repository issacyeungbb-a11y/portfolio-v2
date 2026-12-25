/** 使用者的設定內容不符規則；訊息可直接顯示。 */
export class SettingsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SettingsError';
    this.status = status;
  }
}
