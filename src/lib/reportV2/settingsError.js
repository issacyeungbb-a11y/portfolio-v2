class SettingsError extends Error {
  status;
  constructor(message, status = 400) {
    super(message);
    this.name = "SettingsError";
    this.status = status;
  }
}
export {
  SettingsError
};
