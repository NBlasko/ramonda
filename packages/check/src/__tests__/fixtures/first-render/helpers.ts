export function readLocale(): string {
  return localStorage.getItem("locale") ?? "en"; // REPORT: `??` answers for the item, not the storage
}

export function savedLocale(): string {
  try {
    return localStorage.getItem("locale") ?? "en";
  } catch {
    return "en";
  }
}
