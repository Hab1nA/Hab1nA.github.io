/**
 * Normalize the public GitHub contribution calendar.
 * Source: github-contributions-api.jogruber.de (same calendar GitHub renders).
 */

const DEFAULT_API = 'https://github-contributions-api.jogruber.de/v4';
const UA = 'hab1na-status/1.0';

function timeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

export async function buildContributions(options = {}) {
  const {
    user = 'Hab1nA',
    apiBase = DEFAULT_API,
    timeoutMs = 6000,
    fetchImpl = fetch
  } = options;

  const t = timeout(timeoutMs);
  try {
    const response = await fetchImpl(`${apiBase}/${encodeURIComponent(user)}?y=last`, {
      headers: { accept: 'application/json', 'user-agent': UA },
      signal: t.signal
    });
    if (!response.ok) {
      const error = new Error('HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }

    const raw = await response.json();
    const days = (Array.isArray(raw.contributions) ? raw.contributions : [])
      .filter((day) => day && /^\d{4}-\d{2}-\d{2}$/.test(day.date))
      .map((day) => ({
        date: day.date,
        count: Math.max(0, Number(day.count) || 0),
        level: Math.min(4, Math.max(0, Number(day.level) || 0))
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (!days.length) throw new Error('empty contributions');

    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      login: user,
      source: 'github-contributions-api',
      range: { from: days[0].date, to: days[days.length - 1].date },
      total: days.reduce((sum, day) => sum + day.count, 0),
      days
    };
  } finally {
    t.clear();
  }
}