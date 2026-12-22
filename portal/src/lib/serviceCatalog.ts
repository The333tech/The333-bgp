import { providerDataStatus, type ServiceProvider, type ServiceRuntimeStat } from "../components/serviceStatusLogic";
import type { ServiceCatalogItem, ServiceCandidate, ServiceResolveResponse } from "../types/portal";

export function serviceCategoryClass(category?: string): string {
  const normalized = (category ?? "service").toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `service-category-${normalized || "service"}`;
}

const SERVICE_CATEGORY_LABELS: Record<string, string> = {
  adult: "18+",
  ai: "AI",
  cdn: "CDN",
  cloud: "Облака",
  dev: "Разработка",
  finance: "Финансы",
  gaming: "Игры",
  media: "Медиа",
  messenger: "Мессенджеры",
  other: "Другие",
  platform: "Платформы",
  productivity: "Работа",
  service: "Сервисы",
  social: "Соцсети",
  video: "Видео"
};

export function serviceCategoryLabel(category?: string): string {
  const normalized = (category ?? "service").toLowerCase();
  return SERVICE_CATEGORY_LABELS[normalized] ?? normalized;
}

export function serviceSearchText(service: ServiceCatalogItem): string {
  const providerText = (service.providers ?? [])
    .map((provider) => [provider.name, provider.type, provider.url, provider.path, ...(provider.domains ?? [])].filter(Boolean).join(" "))
    .join(" ");

  return [
    service.id,
    service.title,
    service.description,
    service.category,
    providerText
  ].filter(Boolean).join(" ").toLowerCase();
}

export function serviceCandidateSearchText(candidate: ServiceCandidate): string {
  return [
    candidate.id,
    candidate.title,
    candidate.description,
    candidate.category,
    candidate.source_name,
    candidate.source_code,
    candidate.source_url,
    candidate.risk?.label,
    candidate.risk?.level,
    candidate.risk?.reason,
  ].filter(Boolean).join(" ").toLowerCase();
}

export function compareServiceCandidate(a: ServiceCandidate, b: ServiceCandidate): number {
  const importableDiff = Number(b.importable !== false) - Number(a.importable !== false);
  if (importableDiff) return importableDiff;

  const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
  if (scoreDiff) return scoreDiff;

  return (a.title ?? a.id).localeCompare(b.title ?? b.id, "ru");
}

export function candidateRiskTone(candidate: ServiceCandidate): "ok" | "warn" | "bad" {
  const tone = candidate.risk?.tone;
  if (tone === "bad" || tone === "warn" || tone === "ok") return tone;
  return candidate.risk?.level === "targeted" ? "ok" : "warn";
}

export function compareServiceTitle(a: ServiceCatalogItem, b: ServiceCatalogItem): number {
  return (a.title ?? a.id).localeCompare(b.title ?? b.id, "ru");
}

export function providerIssueText(provider: ServiceProvider): string {
  const lines = [`Провайдер: ${provider.name ?? "без имени"}`];
  const dataStatus = providerDataStatus(provider);
  if (dataStatus.kind !== "checked") lines.push(`Состояние данных: ${dataStatus.text}`);

  if (provider.error) {
    lines.push(`Ошибка: ${provider.error}`);
  }

  if (provider.source?.error) {
    lines.push(`Ошибка источника: ${provider.source.error}`);
  }

  if (Array.isArray(provider.warnings) && provider.warnings.length > 0) {
    lines.push("Предупреждения:");
    provider.warnings.slice(0, 8).forEach((warning, index) => {
      lines.push(`${index + 1}. ${String(warning)}`);
    });
  }

  const domainIssues = provider.domain_stats?.filter((domain) =>
    Boolean(domain.warning) || Boolean(domain.error) || Boolean(domain.note) || Boolean(domain.resolve_errors?.length)
  ) ?? [];

  if (domainIssues.length > 0) {
    lines.push("Домены:");
    domainIssues.slice(0, 8).forEach((domain, index) => {
      const reason =
        domain.error ??
        domain.warning ??
        domain.note ??
        domain.resolve_errors?.[0] ??
        "есть предупреждение";
      lines.push(`${index + 1}. ${domain.domain ?? "домен"}: ${reason}`);
    });
  }

  if (Array.isArray(provider.ignored_samples) && provider.ignored_samples.length > 0) {
    lines.push("Примеры пропущенного:");
    provider.ignored_samples.slice(0, 5).forEach((sample, index) => {
      lines.push(`${index + 1}. ${sample}`);
    });
  }

  if (lines.length === 1) {
    lines.push("Подробных предупреждений backend не передал, доступно только количество.");
  }

  return lines.join("\n");
}

export function serviceIssueText(service: ServiceRuntimeStat | undefined, fallbackTitle: string): string {
  if (!service) return `Модуль: ${fallbackTitle}\nBackend ещё не передал подробную runtime-диагностику.`;

  const lines = [`Модуль: ${service.title ?? service.id ?? fallbackTitle}`];

  if (service.error) {
    lines.push(`Ошибка модуля: ${service.error}`);
  }

  const issueProviders = service.providers?.filter((provider) =>
    providerDataStatus(provider).tone !== "ok"
  ) ?? [];

  if (issueProviders.length > 0) {
    lines.push("Провайдеры:");
    issueProviders.slice(0, 6).forEach((provider, index) => {
      lines.push(`${index + 1}. ${provider.name ?? "provider"}: ${providerDataStatus(provider).label}. ${providerDataStatus(provider).text}`);
    });
  }

  if (lines.length === 1) {
    lines.push("Ошибок и предупреждений нет.");
  }

  return lines.join("\n");
}

export function providerSummary(provider: ServiceProvider): string {
  const details: string[] = [];

  if (typeof provider.max_prefixes === "number") {
    details.push(`max_prefixes=${provider.max_prefixes}`);
  }

  if (typeof provider.max_domains === "number") {
    details.push(`max_domains=${provider.max_domains}`);
  }

  if (Array.isArray(provider.prefixes)) {
    details.push(`${provider.prefixes.length} префиксов`);
  }

  if (Array.isArray(provider.domains)) {
    details.push(`${provider.domains.length} доменов`);
  }

  if (typeof provider.url === "string") {
    details.push(provider.url);
  }

  const source = provider.source;

  if (source && typeof source === "object" && !Array.isArray(source)) {
    const sourceRecord = source as Record<string, unknown>;

    if (typeof sourceRecord.source_url === "string") {
      details.push(sourceRecord.source_url);
    } else if (typeof sourceRecord.url === "string") {
      details.push(sourceRecord.url);
    } else if (typeof sourceRecord.source_path === "string") {
      details.push(sourceRecord.source_path);
    }
  }

  const uniqueDetails = [...new Set(details)];

  return uniqueDetails.length ? uniqueDetails.join(" · ") : "—";
}

export function previewRuntime(result: ServiceResolveResponse): ServiceRuntimeStat {
  return { ...result, accepted: result.final_count, error: result.errors?.join("; ") || null };
}
