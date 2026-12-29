// Deciding whether a newer extension version is available. Pure, so it is
// tested on its own. Versions look like "1.1.0"; numbers beat pre-release words.
export function parseVersion(v) {
  return String(v ?? "").split(/[.+~-]/).filter(Boolean).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

export function isNewer(remote, current) {
  const a = parseVersion(remote), b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x === y) continue;
    if (typeof x === typeof y) return x > y;
    return typeof x === "number";   // 1.1.0 is newer than 1.1.0-beta
  }
  return false;
}

/** Highest version offered for this add-on in a Firefox update manifest. */
export function latestVersion(updates, addonId) {
  const list = updates?.addons?.[addonId]?.updates;
  if (!Array.isArray(list)) return null;
  return list.reduce((best, u) => (best === null || isNewer(u.version, best) ? u.version : best), null);
}
