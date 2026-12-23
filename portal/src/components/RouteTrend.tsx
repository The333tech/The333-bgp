import type { UpdateHistoryRecord } from "../types/api";

export function RouteTrend({ records }: { records: UpdateHistoryRecord[] }) {
  const values = records.filter(record => record.ok && typeof record.final_count === "number")
    .slice(-20).map(record => Number(record.final_count));
  if (values.length < 2) return <small>Для графика нужны два успешных сбора</small>;

  const min = Math.min(...values);
  const max = Math.max(...values);
  // Don't exaggerate a change of just one prefix on a nearly flat graph.
  const range = Math.max(max - min, max * 0.02, 1);
  const points = values.map((value, i) => [
    i * 240 / (values.length - 1), 27 - (value - (max + min) / 2) * 44 / range,
  ]);
  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const caption = `Итоги последних сборов: ${values.length}. Минимум: ${min}, максимум: ${max}.`;
  return <svg className="route-trend" role="img" aria-label={caption} viewBox="-4 0 248 56" preserveAspectRatio="none">
    <title>{caption}</title>
    <path d="M0 10H240 M0 28H240 M0 46H240" stroke="currentColor" strokeDasharray="2 4" opacity=".18" />
    <polygon points={`0,55 ${line} 240,55`} fill="currentColor" opacity=".08" />
    <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    <circle cx="240" cy={points[points.length - 1][1]} r="3" fill="currentColor" />
  </svg>;
}
