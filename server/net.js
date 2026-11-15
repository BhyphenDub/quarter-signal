// Shared HTTP helper for every upstream feed and venue adapter.
export async function getJson(url, options = {}) {
  const start = performance.now();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': 'QuarterSignal/0.1 (market research)', Accept: 'application/json', ...(options.headers || {}) },
  });
  if (!response.ok) throw new Error(`Upstream HTTP ${response.status} (${new URL(url).hostname})`);
  return {
    data: await response.json(),
    rtt: Math.round(performance.now() - start),
    at: Date.now() - Math.max(0, Number(response.headers.get('age') || 0)) * 1000,
  };
}
