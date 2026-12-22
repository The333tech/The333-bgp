import { bgpSessionView } from "../components/bgpStatusLogic";
import { countServiceErrors, countServiceWarnings, type ServiceRuntimeStat } from "../components/serviceStatusLogic";
import type { PortalData, ServiceCatalogItem, ServicesResponse } from "../types/portal";

export function serviceState(data: PortalData): { label: string; tone: "ok" | "warn" } {
  if (data.ready?.ready === true) return { label: "работает", tone: "ok" };
  return { label: data.ready ? "требует внимания" : "нет данных", tone: "warn" };
}

export function bgpAvailable(data: PortalData): boolean | undefined {
  return data.ready?.gobgp_ready ?? data.diagnostics?.gobgp_ready;
}

export function publicationState(data: PortalData) {
  const state = data.ready?.publication ?? data.diagnostics?.publication;
  if (!state || state.mode === "publishing") return "publishing";
  return state.mode === "paused" && state.confirmed ? "paused" : "uncertain";
}

export function bgpView(data: PortalData) {
  const state = publicationState(data);
  if (state === "uncertain") return { label: "пауза не подтверждена", healthy: false };
  return bgpSessionView(bgpAvailable(data), state === "paused", data.diagnostics?.bgp_sessions);
}

export function publishedTotal(data: PortalData) {
  const state = publicationState(data);
  if (state === "paused") return "Пауза";
  if (state === "uncertain") return "—";
  return data.ready?.advertised_count?.toLocaleString("ru-RU") ?? "—";
}

export function serviceEnabled(
  services: ServicesResponse | null,
  serviceId: string
): boolean {
  return services?.state?.services?.[serviceId]?.enabled === true;
}

export function countServiceProviders(service: ServiceCatalogItem): number {
  return service.providers?.length ?? 0;
}

export function getServiceRuntime(services: ServicesResponse | null, serviceId: string): ServiceRuntimeStat | undefined {
  return services?.cache?.service_stats?.find((service) => service.id === serviceId);
}

export function countCacheWarnings(services: ServicesResponse | null): number {
  return services?.cache?.service_stats?.reduce((total, service) => total + countServiceWarnings(service), 0) ?? 0;
}

export function countCacheErrors(services: ServicesResponse | null): number {
  return services?.cache?.service_stats?.reduce((total, service) => total + countServiceErrors(service), 0) ?? 0;
}

export function formatServiceNumber(value: number | null | undefined): string | number {
  return typeof value === "number" ? value : "—";
}
