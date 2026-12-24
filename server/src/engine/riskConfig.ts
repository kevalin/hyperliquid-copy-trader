export function parseStoredCoinList(
  raw: string | null | undefined,
): string[] | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return null;
    }
    const values = parsed
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().toUpperCase())
      .filter((item) => item.length > 0);
    return values.length > 0 ? [...new Set(values)] : null;
  } catch {
    return null;
  }
}

export function isCoinAllowed(
  coin: string,
  whitelist: readonly string[] | null | undefined,
  blacklist: readonly string[] | null | undefined,
): boolean {
  const normalized = coin.trim().toUpperCase();
  if (blacklist && blacklist.includes(normalized)) {
    return false;
  }
  if (whitelist && whitelist.length > 0 && !whitelist.includes(normalized)) {
    return false;
  }
  return true;
}
