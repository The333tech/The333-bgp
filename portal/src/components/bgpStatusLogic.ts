export type BgpSessions = {
  available: boolean;
  configured: number | null;
  enabled: number | null;
  established: number | null;
  disabled: number | null;
  unknown: number | null;
  checked_at: string;
};

export function bgpSessionView(daemon: boolean | undefined, paused: boolean, sessions?: BgpSessions) {
  if (paused) return { label: "пауза", healthy: false };
  if (daemon === false) return { label: "GoBGP офлайн", healthy: false };
  if (daemon !== true) return { label: "нет данных", healthy: false };
  if (!sessions?.available) return { label: "пиры: нет данных", healthy: false };
  const counts = [sessions.configured, sessions.enabled, sessions.established, sessions.disabled, sessions.unknown];
  if (counts.some((value) => !Number.isSafeInteger(value) || Number(value) < 0)
    || sessions.enabled! + sessions.disabled! > sessions.configured!
    || sessions.established! > sessions.enabled!) return { label: "пиры: нет данных", healthy: false };
  if (!sessions.configured) return { label: "нет пиров", healthy: false };
  if (!sessions.enabled && !sessions.unknown) return { label: "пиры отключены", healthy: false };
  return {
    label: `пиры: ${sessions.established}/${sessions.enabled}`,
    healthy: sessions.enabled! > 0 && sessions.established === sessions.enabled && sessions.unknown === 0,
  };
}
