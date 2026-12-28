export function formatCostUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatBytesCompact(bytes: number): string {
  const safe = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safe < 1024) return `${Math.round(safe)} Б`;
  if (safe < 1024 * 1024) {
    const kb = safe / 1024;
    return `${kb >= 10 ? kb.toFixed(0) : kb.toFixed(1)} КБ`;
  }
  return `${(safe / (1024 * 1024)).toFixed(1)} МБ`;
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 мс";
  if (ms < 1000) return `${Math.round(ms)} мс`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} с`;
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins} м ${secs} с` : `${mins} м`;
}

export function formatRelativeAge(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return "сейчас";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} мин`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} ч`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} д`;
  return `${Math.floor(days / 30)} мес`;
}

export function formatCacheHitPct(cached: number | undefined, input: number | undefined): string | null {
  if (!cached || !input || cached <= 0 || input <= 0) return null;
  const pct = Math.min(100, Math.round((cached / input) * 100));
  return pct > 0 ? `${pct}%` : null;
}
