const prefix = "agx-team-workspace-v1:";

export function readTeamPreference(key: string): string | null {
  try {
    return localStorage.getItem(prefix + key);
  } catch {
    return null;
  }
}

export function saveTeamPreference(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(prefix + key, value);
    else localStorage.removeItem(prefix + key);
  } catch {
    // Navigation must also work when local storage is unavailable.
  }
}
