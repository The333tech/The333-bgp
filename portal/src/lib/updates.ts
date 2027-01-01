import type { ProductUpdatesResponse, ProductUpdateVersion } from "../components/useProductUpdates";

export const PRODUCT_VERSION = "0.99.2b";
export const UPDATE_VERSIONS = [
  {
    id: "0.99.2b",
    version: "0.99.2b",
    title: "v0.99.2b",
    channel: "beta",
    status: "текущая версия",
    date: "январь 2027",
    changelog: [
      "Перед обновлением портал сравнивает ревизию GoBGP Core и версии Docker Compose. Если возможен перерыв BGP или не хватает данных, портал предупреждает об этом и запрашивает подтверждение.",
      "Проверка службы обновлений показывает, запустится ли она вместе с Docker. Для штатной службы доступна подсказка по восстановлению автозапуска. Пользовательские настройки не перезаписываются автоматически.",
      "При переходе с v0.99.1b ревизия Core остаётся 4.9.0-r5. Новая проверка в портале начнёт работать со следующего обновления после установки v0.99.2b."
    ]
  }
];

export function formatProductVersion(version?: string | null, channel?: string | null): string {
  const normalizedVersion = (version || PRODUCT_VERSION).trim();
  const versionLabel = normalizedVersion.startsWith("v") ? normalizedVersion : `v${normalizedVersion}`;
  if (channel === "beta" && /b$/i.test(normalizedVersion)) return versionLabel;
  return channel ? `${versionLabel} ${channel}` : versionLabel;
}

function versionWeight(version?: string | null): number[] {
  const raw = (version || "").replace(/^v/i, "");
  const prerelease = /(?:b|-beta(?:\.|$))/i.test(raw) ? -1 : 0;
  const numeric = raw
    .replace(/^v/i, "")
    .replace(/[^0-9.].*$/, "")
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
  while (numeric.length < 3) numeric.push(0);
  return [...numeric.slice(0, 3), prerelease];
}

export function compareProductVersions(a?: string | null, b?: string | null): number {
  const left = versionWeight(a);
  const right = versionWeight(b);
  const length = Math.max(left.length, right.length, 3);

  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }

  return 0;
}

export function currentUpdateVersions(versions: ProductUpdateVersion[], latest?: ProductUpdatesResponse["latest"]): ProductUpdateVersion[] {
  return (["stable", "beta"] as const).flatMap((channel) => {
    const inChannel = versions.filter((version) => version.channel === channel);
    const selected = inChannel.find((version) => version.version === latest?.[channel])
      ?? inChannel.reduce<ProductUpdateVersion | null>((newest, version) =>
        !newest || compareProductVersions(version.version, newest.version) > 0 ? version : newest, null);
    return selected ? [selected] : [];
  });
}

export function productUpdateNotice(updates: ProductUpdatesResponse | null): ProductUpdateVersion | null {
  if (!updates?.ok || !updates.manifest_url || updates.manifest_unavailable) return null;

  const currentVersion = updates.current_version ?? PRODUCT_VERSION;
  const versions = updates.versions ?? [];
  const latestVersions = [
    updates.latest?.stable ? versions.find((version) => version.version === updates.latest?.stable) ?? { version: updates.latest.stable, channel: "stable" } : null,
    updates.latest?.beta ? versions.find((version) => version.version === updates.latest?.beta) ?? { version: updates.latest.beta, channel: "beta" } : null,
  ].filter(Boolean) as ProductUpdateVersion[];

  return [...latestVersions, ...versions]
    .filter((version, index, all) => all.findIndex((item) => item.version === version.version) === index)
    .filter((version) => compareProductVersions(version.version, currentVersion) > 0)
    .sort((a, b) => compareProductVersions(b.version, a.version))
    [0] ?? null;
}
