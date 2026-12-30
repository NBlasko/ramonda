export function readLocale(): string {
  return localStorage.getItem("locale") ?? "en"; // REPORT: `??` answers for the item, not the storage
}

export function savedLocale(): string {
  try {
    return localStorage.getItem("locale") ?? "en"; // REPORT the render shows the one in `shownSaved`
  } catch {
    return "en";
  }
}

export function savedPrefs(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem("prefs") ?? "{}");
  } catch {
    return {};
  }
}
