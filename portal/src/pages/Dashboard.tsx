import { motion } from "motion/react";
import { RouteMap } from "../components/RouteMap";
import { RouteTrend } from "../components/RouteTrend";
import { IconArrowUpRight } from "@tabler/icons-react";
import type { DiagnosticsResponse } from "../types/api";
import { serviceCoverageProfile, serviceDataStatus, serviceRouteCount, type ServiceRuntimeStat } from "../components/serviceStatusLogic";
import type { PortalData, ActivePage } from "../types/portal";
import { bgpAvailable, publicationState, bgpView, publishedTotal, serviceEnabled } from "../lib/status";
import {
  formatDate,
  formatRuUnit,
  routeCountLabel,
  formatBytes,
  formatDurationSeconds,
  formatPercent,
  statusClass,
  routeScheduleLabel,
} from "../lib/format";
import { triggerLabel, historyRouteSetLabel } from "../lib/history";
import { InfoTip } from "../components/ui/Hints";
import { buildPortalEvents } from "../components/RouteTasks";

const HISTORY_HELP = `История:
Количество записей в update_history.jsonl. Там фиксируются запуски, ручные обновления, автообновления и ошибки.`;

type DashboardServiceStat = ServiceRuntimeStat;

type DashboardStatusItem = {
  label: string;
  detail: string;
  tone: "ok" | "warn" | "bad";
  help?: string;
};

type DashboardDiagnostics = DiagnosticsResponse & {
  last_status?: {
    ok?: boolean;
    duration_seconds?: number | null;
    prefix_summary?: { count?: number | null };
    apply?: {
      added?: number | null;
      deleted?: number | null;
      unchanged?: number | null;
      advertised_count?: number | null;
    };
    meta?: {
      group_stats?: Array<{
        selected_source?: string | null;
        ok?: boolean;
        errors?: string[];
      }>;
      service_routes?: {
        enabled?: boolean;
        enabled_count?: number;
        services_count?: number;
        final_count?: number;
        service_stats?: DashboardServiceStat[];
      };
    };
    time?: string;
    updated_at?: string;
    error?: string | null;
  };
};

function countEnabledSources(data: PortalData): number {
  return data.sources?.sources.filter((source) => source.enabled).length ?? 0;
}

function routeValue(value: number | null | undefined): string | number {
  return typeof value === "number" ? value : "—";
}

export function Dashboard({ data, navigate }: { data: PortalData; navigate: (target: ActivePage) => void }) {
  const ready = data.ready;
  const diagnostics = data.diagnostics as DashboardDiagnostics | null;
  const latestEvent = data.history?.history.slice(-1)[0] ?? null;
  const portalEvents = buildPortalEvents(data);
  const publication = publicationState(data);
  const paused = publication === "paused";
  const uncertain = publication === "uncertain";
  const peer = bgpView(data);
  const peerTone = peer.healthy ? "ok" : "warn";
  const schedule = data.runtimeSettings?.route_auto_update;
  const recentEvents = portalEvents.slice(0, 6);
  const lastStatus = diagnostics?.last_status;
  const services = data.services;
  const servicesCache = services?.cache;
  const servicesRuntimeStats = servicesCache?.service_stats ?? [];
  const serviceCatalog = services?.catalog ?? [];
  const enabledServicesFromState = serviceCatalog.filter((service) => serviceEnabled(services, service.id));
  const selectedSource =
    (latestEvent ? historyRouteSetLabel(latestEvent) : null) ||
    lastStatus?.meta?.group_stats?.find((group) => group.selected_source)?.selected_source ||
    "—";
  const publishedCount = ready?.advertised_count;
  const baseUpdateCount = latestEvent?.final_count ?? lastStatus?.prefix_summary?.count;
  const ribCount = ready?.rib_count;
  const comparison = ready?.rib_comparison;
  const lastGoodCount = ready?.last_good_count ?? diagnostics?.last_good_routes_summary?.count;
  const enabledSourceCount = countEnabledSources(data);
  const totalSourceCount = data.sources?.sources.length ?? diagnostics?.sources_count ?? null;
  const bgpReady = bgpAvailable(data);
  const ribKnown = bgpReady === true && publication === "publishing" &&
    typeof publishedCount === "number" && typeof ribCount === "number";
  const routeMismatch = ribKnown && (publishedCount !== ribCount || comparison?.matches === false);
  const ribText = paused ? "пауза" : !ribKnown ? "нет данных" : routeMismatch ? "расхождение" :
    comparison?.matches ? "состав совпадает" : "количество совпадает";
  const ribDetail = paused ? "публикация приостановлена" : uncertain ? "пауза не подтверждена" :
    !ribKnown ? "нет согласованного снимка, повторите сверку" : !routeMismatch ? ribText :
      comparison ? `нет: ${comparison.missing_count} · лишних: ${comparison.extra_count} · Community: ${comparison.changed_count} · прочих: ${comparison.unclassified_count}` :
      `опубликовано: ${publishedCount}, в RIB: ${ribCount}`;
  const serviceRoutes = servicesCache ?? lastStatus?.meta?.service_routes;
  const serviceStats = servicesRuntimeStats.length > 0 ? servicesRuntimeStats : serviceRoutes?.service_stats ?? [];
  const moduleRoutesCount = serviceRoutes?.final_count;
  const activeServices: DashboardServiceStat[] =
    serviceStats.length > 0
      ? serviceStats.filter((service) => service.enabled || service.selected)
      : enabledServicesFromState.map((service) => ({
          id: service.id,
          title: service.title,
          enabled: true,
          accepted: undefined,
          error: null
        }));
  const broadRiskModules = activeServices.filter((service) =>
    serviceCoverageProfile({ id: service.id ?? "", category: service.category }, service).broad
  );
  const moduleDataIssues = activeServices.filter((service) => serviceDataStatus(service).tone !== "ok");
  const moduleDataTone = moduleDataIssues.some((service) => serviceDataStatus(service).tone === "bad")
    ? "bad" : moduleDataIssues.length > 0 || !services ? "warn" : "ok";
  const activeModuleCount = services
    ? servicesCache?.enabled_count ?? enabledServicesFromState.length
    : serviceRoutes?.enabled_count ?? activeServices.length;
  const totalModuleCount = services
    ? serviceCatalog.length || servicesCache?.services_count || 0
    : serviceRoutes?.services_count ?? (serviceStats.length || "—");
  const backendOk = ready !== null || diagnostics?.ok === true;
  // A failed job may reach history even when the previous successful snapshot remains active.
  const lastUpdateOk = ready && !ready.unconfigured && ready.status_ok === false
    ? false : latestEvent?.ok ?? lastStatus?.ok;
  const lastError = ready?.source_settings_restored ? "Настройки источника восстановлены. " +
    (lastStatus?.error || "Проверьте действующий набор в RIB.") :
    (lastStatus?.ok === false && lastStatus.error) || latestEvent?.error || "есть ошибка обновления";
  const disk = data.serverResources?.disk;
  const diskTone: DashboardStatusItem["tone"] =
    disk?.pressure === "critical" ? "bad" : disk?.pressure === "warning" ? "warn" : "ok";
  const statusItems: DashboardStatusItem[] = [
    {
      label: "Backend API",
      detail: backendOk
        ? ready?.unconfigured
          ? "готов к первичной настройке"
          : ready?.ready === false ? "отвечает, проверка готовности не пройдена" : "отвечает штатно"
        : "нет актуального ответа API",
      tone: backendOk ? "ok" : "warn",
      help: backendOk ? undefined : `Backend API:
Источник данных: /backend/ready
Не получен актуальный ответ проверки готовности или диагностики.

Что проверить:
1. Контейнер the333-bgp-backend.
2. Endpoint /backend/ready.
3. Свежие ошибки backend в docker logs.`
    },
    {
      label: "GoBGP",
      detail: bgpReady === true ? "GoBGP доступен" : bgpReady === false ? "GoBGP недоступен" : "нет данных GoBGP",
      tone: statusClass(bgpReady),
      help: bgpReady === true ? undefined : `BGP:
Источник данных: /backend/ready
gobgp_ready=${String(ready?.gobgp_ready ?? "нет данных")}

Что проверить:
1. Контейнер the333-gobgp-core.
2. BGP-сессию с MikroTik.
3. Ошибки в docker logs the333-gobgp-core.`
    },
    {
      label: "Пиры BGP",
      detail: peer.label,
      tone: peerTone,
      help: peerTone === "ok" ? undefined : `Соединения с роутерами проверяются отдельно от процесса GoBGP.
Источник данных: /backend/api/diagnostics, bgp_sessions.

Проверьте включённые пиры, их адреса, ASN и состояние established в разделе «Подключения».
На MikroTik: /routing/bgp/session/print detail.
Пиры, отключённые пользователем, автоматически не включаются.`
    },
    {
      label: "RIB и опубликованные",
      detail: ribDetail,
      tone: !ribKnown ? "warn" : routeMismatch ? "bad" : "ok",
      help: routeMismatch ? `RIB и опубликованные маршруты:
Источник данных: /backend/ready
advertised_count=${routeValue(publishedCount)}
rib_count=${routeValue(ribCount)}

Что не так:
${ribDetail}. Сверка: ${formatDate(ready?.time)}
${comparison ? [comparison.missing.length && "Отсутствуют: " + comparison.missing.join(", "),
    comparison.extra.length && "Лишние: " + comparison.extra.join(", "),
    comparison.changed.length && "Другие Community: " + comparison.changed.join(", "),
    "Показано до 10 сетей каждого вида."].filter(Boolean).join("\n") : ""}

Что проверить:
1. Последнее применение маршрутов.
2. Логи GoBGP.
3. Файлы advertised_prefixes.txt и текущий RIB.` : ribKnown ?
        `Сверка: ${formatDate(ready?.time)}. ${comparison?.attributes_checked ? "Проверены префиксы и Community." :
          comparison ? "Проверены префиксы. Полных данных о Community нет." : "Сравнены только счётчики."} Приём на роутере не проверялся.` : undefined
    },
    {
      label: "Последнее обновление",
      detail: lastUpdateOk === false ? lastError : lastUpdateOk === true ? "последний запуск без ошибки" : "нет данных о последнем запуске",
      tone: statusClass(lastUpdateOk),
      help: lastUpdateOk === false ? `Последнее обновление:
Источник данных: update_history.jsonl / status.json
trigger=${latestEvent?.trigger ?? "нет данных"}
time=${formatDate(latestEvent?.time ?? lastStatus?.updated_at ?? lastStatus?.time)}
error=${lastError}

Что проверить:
1. Предпроверку источников.
2. Источник ${selectedSource}.
3. Последнюю запись во вкладке История.` : undefined
    },
    {
      label: "Источники маршрутов",
      detail: totalSourceCount === null ? "нет данных по sources.json" : `${enabledSourceCount}/${totalSourceCount} включено`,
      tone: enabledSourceCount > 0 ? "ok" : "warn",
      help: enabledSourceCount > 0 ? undefined : `Источники маршрутов:
Источник данных: sources.json
Включено: ${enabledSourceCount}
Всего: ${totalSourceCount ?? "нет данных"}

Что не так:
Нет включённых источников маршрутов. Итоговый список маршрутов может не обновляться.

Что проверить:
1. Вкладку Источники маршрутов.
2. Включён ли хотя бы один нужный источник.`
    },
    {
      label: "Модули сервисов",
      detail: `${activeModuleCount}/${totalModuleCount} включено${moduleDataIssues.length > 0 ? ` · проверить данные: ${moduleDataIssues.length}` : ""}`,
      tone: moduleDataTone,
      help: moduleDataIssues.length > 0 ? `Модули сервисов:
Источник данных: /api/services cache.service_stats
Требуют проверки данных: ${moduleDataIssues.length}

${moduleDataIssues.map((service) => `- ${service.title ?? service.id}: ${serviceDataStatus(service).label}. ${serviceDataStatus(service).text}`).join("\n")}

Что проверить:
1. Вкладку Модули сервисов.
2. Предпросмотр проблемного модуля.
3. DNS/HTTP-доступность его провайдеров.` : undefined
    },
    {
      label: "Дисковое пространство",
      detail: disk ? `${formatBytes(disk.free_bytes)} свободно · ${formatPercent(disk.used_percent)} занято` : "нет данных",
      tone: disk ? diskTone : "warn",
      help: diskTone === "ok" && disk ? undefined : `Дисковое пространство:
Свободно: ${disk ? formatBytes(disk.free_bytes) : "нет данных"}
Занято: ${formatPercent(disk?.used_percent)} от доступного объёма
Резерв файловой системы: ${disk?.reserved_bytes == null ? "нет данных" : formatBytes(disk.reserved_bytes)}
${disk?.update_budget_mode === "adaptive" ? "Базовый запас (без файлов релиза и отката)" : "Минимум для обновления со сборкой"}: ${disk?.update_min_free_bytes ? formatBytes(disk.update_min_free_bytes) : "нет данных"}
${disk?.update_budget_mode === "adaptive" ? "Точный объём проверяет updater перед загрузкой образов и установкой." : ""}

Что проверить:
1. Старые Docker images и build cache.
2. Архивы в /opt/the333-bgp/backups.
3. Свободное место перед обновлением.`
    }
  ];
  const readyMessages: Record<string, string> = {
    "last status is not ok": "Последний сбор маршрутов завершился ошибкой.",
    "gobgp API is not ready": "GoBGP не отвечает на проверку готовности.",
    "publication pause is not confirmed by GoBGP": "Остановка публикации не подтверждена GoBGP."
  };
  const readyErrors = (ready?.errors ?? []).map((error) => readyMessages[error] ?? error);
  const routeFreshness = diagnostics?.route_freshness;
  const declines = diagnostics?.source_declines ?? [];
  if (declines.length) {
    statusItems.push({
      label: "Потери покрытия IPv4",
      detail: "Источников: " + declines.length + " · несколько сборов подряд",
      tone: "warn",
      help: "Часть адресов выбыла из списка и больше не покрыта другими маршрутами. Проверьте изменения в разделе «Источники маршрутов»: " + declines.join(", ") + ". Это не обязательно ошибка.",
    });
  }

  if (routeFreshness?.status === "stale") {
    statusItems.push({
      label: "Свежесть маршрутов",
      detail: `нет успешного применения ${formatDurationSeconds(routeFreshness.age_seconds)}`,
      tone: "warn",
      help: `Последний успешный набор маршрутов:
${formatDate(routeFreshness.snapshot_updated_at ?? undefined)}
Порог предупреждения: ${formatDurationSeconds(routeFreshness.threshold_seconds)}.

Проверьте автообновление, доступность источников и последние события. Старые маршруты остаются опубликованными до успешного применения нового набора.`
    });
  } else if (routeFreshness?.status === "unknown" && (lastGoodCount ?? 0) > 0) {
    statusItems.push({
      label: "Свежесть маршрутов",
      detail: "время успешного набора неизвестно",
      tone: "warn",
      help: "Проверьте сохранённый снимок и последнее успешное обновление. Возраст маршрутов не удалось подтвердить."
    });
  }

  if (readyErrors.length > 0) {
    statusItems.unshift({
      label: "Ready-check",
      detail: readyErrors.slice(0, 2).join("; "),
      tone: "bad",
      help: `Ready-check:
Источник данных: /backend/ready

Ошибки:
${readyErrors.map((error) => `- ${error}`).join("\n")}

Что проверить:
1. Backend readiness.
2. GoBGP readiness.
3. Последние backend-логи.`
    });
  }

  if (broadRiskModules.length > 0) {
    statusItems.push({
      label: "Широкие модули сервисов",
      detail: broadRiskModules.map((service) => service.title ?? service.id).join(", "),
      tone: "warn",
      help: `Широкие модули сервисов:
Источник данных: /api/services cache.service_stats

Включены:
${broadRiskModules.map((service) => `- ${service.title ?? service.id}`).join("\n")}

Что требует внимания:
Эти модули могут добавлять маршруты крупных платформ или CDN и затрагивать больше сервисов, чем один конкретный сайт.

Что проверить:
1. Действительно ли эти модули нужно держать включёнными.
2. Предпросмотр применения маршрутов перед обновлением.`
    });
  }

  const workingStatusItems = statusItems.filter((item) => item.tone === "ok");
  const attentionStatusItems = statusItems.filter((item) => item.tone !== "ok");
  const attentionIssueCount = attentionStatusItems.length;
  const workingStatusLabel = workingStatusItems.length === 1 ? "не требует внимания" : "не требуют внимания";
  const attentionStatusLabel = attentionIssueCount === 1 ? "требует внимания" : "требуют внимания";
  const broadRiskTitle = broadRiskModules.map((service) => service.title ?? service.id).join(", ");
  const broadRiskHelp = `Широкие модули сервисов:
Источник данных: /api/services cache.service_stats

Включены:
${broadRiskModules.map((service) => `- ${service.title ?? service.id}`).join("\n")}

Что требует внимания:
Эти модули могут добавлять маршруты крупных платформ или CDN и затрагивать больше сервисов, чем один конкретный сайт.

Что проверить:
1. Действительно ли эти модули нужно держать включёнными.
2. Предпросмотр применения маршрутов перед обновлением.`;
  const backendStatusHelp = statusItems.find((item) => item.label === "Backend API")?.help;
  const bgpStatusHelp = statusItems.find((item) => item.label === "Пиры BGP")?.help;
  const ribStatusHelp = statusItems.find((item) => item.label === "RIB и опубликованные")?.help;
  const heroAttentionHelp = attentionIssueCount > 0
    ? `Требует внимания:
${attentionStatusItems.map((item) => `- ${item.label}: ${item.detail}`).join("\n")}

Подробности смотри в блоке «Статус системы».`
    : undefined;
  const heroFactItems: Array<{ key: string; tone: "ok" | "warn" | "bad"; text: string; help?: string }> = [
    {
      key: "backend",
      tone: backendOk ? "ok" : "warn",
      text: `Backend: ${backendOk ? "работает" : "нет данных"}`,
      help: backendOk ? undefined : backendStatusHelp
    },
    {
      key: "bgp",
      tone: peerTone,
      text: `BGP: ${peer.label}`,
      help: bgpReady === true ? undefined : bgpStatusHelp
    },
    {
      key: "rib",
      tone: !ribKnown ? "warn" : routeMismatch ? "bad" : "ok",
      text: `RIB: ${ribText}`,
      help: ribStatusHelp
    },
    {
      key: "attention",
      tone: attentionIssueCount > 0 ? "warn" : "ok",
      text: `Внимание: ${attentionIssueCount}`,
      help: heroAttentionHelp
    }
  ];

  return (
    <motion.div
      className="dashboard ops-dashboard"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.26 }}
    >
      <section className="ops-hero-card">
        <div className="ops-hero-facts" aria-label="Ключевые показатели дашборда">
          {heroFactItems.map((item) => (
            item.help ? (
              <InfoTip
                className="ops-hero-fact-tip"
                label={`Подробности: ${item.text}`}
                text={item.help}
                key={item.key}
              >
                <span className={`ops-hero-fact ${item.tone}`}>
                  {item.text}
                  <span className="ops-hero-fact-info" aria-hidden="true">i</span>
                </span>
              </InfoTip>
            ) : (
              <span className={`ops-hero-fact ${item.tone}`} key={item.key}>{item.text}</span>
            )
          ))}
        </div>
      </section>

      <div className="overview">
        <button className="published-stat" type="button" onClick={() => navigate("history")} title={HISTORY_HELP}>
          <span>Опубликовано <IconArrowUpRight size={17} /></span>
          <strong>{publishedTotal(data)}</strong>
          <span className="route-delta">
            {lastUpdateOk && latestEvent?.ok && latestEvent.added != null && latestEvent.deleted != null
              ? <><b className="ok">+{latestEvent.added}</b><b className="bad">−{latestEvent.deleted}</b>за сбор</>
              : lastUpdateOk === false ? "Последний сбор не выполнен" : "Нет данных об изменениях"}
          </span>
          <RouteTrend records={data.history?.history ?? []} />
          <small>{latestEvent?.time ? `Сбор: ${formatDate(latestEvent.time)}` : "История сборов"}</small>
        </button>
        <RouteMap navigate={navigate} paused={paused}
          summary={schedule ? routeScheduleLabel(schedule) : "Расписание недоступно"}
          items={[
            { kind: "source", title: "Источники", value: data.sources ? `${enabledSourceCount} / ${totalSourceCount}` : "—",
              tone: !data.sources ? "unknown" : enabledSourceCount > 0 ? "ok" : "warn",
              detail: data.sources ? `Включено источников: ${enabledSourceCount}. В расчёт входят списки по URL и ручные записи.` : "Список источников недоступен.",
              target: "sources", link: "К источникам" },
            { kind: "processor", title: "Сбор маршрутов", value: lastGoodCount?.toLocaleString("ru-RU") ?? "—",
              tone: lastUpdateOk === false ? "bad" : !lastUpdateOk || lastGoodCount == null ? "unknown" : routeFreshness?.status === "stale" ? "warn" : moduleDataTone,
              detail: lastUpdateOk === false ? (lastGoodCount == null ? "Сбор не выполнен." : "Сбор не выполнен. Показан последний удачный набор.") :
                routeFreshness?.status === "stale" ? "Последний удачный набор устарел." :
                !lastUpdateOk || lastGoodCount == null ? "Нет данных о последнем успешном сборе." :
                moduleDataIssues.length > 0 ? `Модули с замечаниями: ${moduleDataIssues.length}. Проверьте результаты сбора.` :
                `Последний удачный набор. Активные модули: ${services ? activeModuleCount : "—"}/${totalModuleCount}.`,
              target: lastUpdateOk === false ? "history" : "services", link: lastUpdateOk === false ? "К истории" : "К модулям" },
            { kind: "core", title: "GoBGP RIB", value: ribCount?.toLocaleString("ru-RU") ?? "—",
              tone: bgpReady === false || routeMismatch ? "bad" : paused || uncertain ? "warn" : !ribKnown ? "unknown" : "ok",
              detail: bgpReady === false ? "GoBGP недоступен." : paused ? "Публикация остановлена." :
                uncertain ? "Остановка пиров не подтверждена. Проверьте состояние BGP." :
                routeMismatch ? `Расхождение: ${ribDetail}.` :
                !ribKnown ? "Недостаточно данных для сверки." : `Сверка: ${formatDate(ready?.time)} · ${ribText}.`,
              target: "routes", link: "К маршрутам" },
            { kind: "router", title: "Пиры BGP", value: paused ? "Пауза" : uncertain ? "Не подтверждено" : peer.label.replace(/^пиры: /, ""),
              tone: uncertain ? "bad" : paused ? "warn" : bgpReady === false ? "bad" :
                !bgpReady || !diagnostics?.bgp_sessions?.available ? "unknown" : peerTone,
              detail: paused ? "Публикация остановлена." : peer.healthy
                ? "Соединения установлены. Приём маршрутов проверяется на стороне роутеров." : `Состояние: ${peer.label}. Проверьте подключения.`,
              target: "diagnostics", link: "К подключениям" },
          ]} />
      </div>

      <div className="ops-grid">
        <section className="panel-card compact-panel ops-card ops-status-card">
          <div className="panel-title">
            <h2>Статус системы</h2>
            <span className="ops-status-counts" aria-label="Сводка статуса системы">
              <span className="ops-status-count ok">
                <strong>{workingStatusItems.length}</strong> {workingStatusLabel}
              </span>
              <span className={`ops-status-count ${attentionIssueCount > 0 ? "warn" : "ok"}`}>
                <strong>{attentionIssueCount}</strong> {attentionStatusLabel}
              </span>
            </span>
          </div>

          <div className="ops-status-sections" tabIndex={0} role="region" aria-label="Проверки системы">
            {attentionStatusItems.length > 0 && (
              <div className="ops-status-section">
                <div className="ops-status-heading warn">
                  <span>Требует внимания</span>
                  <strong>{attentionIssueCount}</strong>
                </div>
                <div className="ops-attention-list">
                  {attentionStatusItems.map((item) => (
                    item.help ? (
                      <InfoTip
                        className="ops-status-row-tip"
                        label={`Что требует внимания: ${item.label}`}
                        text={item.help}
                        key={item.label}
                      >
                        <span className={`ops-attention-row ${item.tone}`}>
                          <span className="ops-attention-dot" aria-hidden="true" />
                          <span className="ops-attention-main">
                            <strong>{item.label}</strong>
                            <span className="ops-attention-detail">{item.detail}</span>
                          </span>
                          <span className="ops-attention-help" aria-hidden="true">i</span>
                        </span>
                      </InfoTip>
                    ) : (
                      <span className={`ops-attention-row ${item.tone}`} key={item.label}>
                        <span className="ops-attention-dot" aria-hidden="true" />
                        <span className="ops-attention-main">
                          <strong>{item.label}</strong>
                          <span className="ops-attention-detail">{item.detail}</span>
                        </span>
                      </span>
                    )
                  ))}
                </div>
              </div>
            )}
            <div className="ops-status-section">
              <div className="ops-status-heading">
                <span>В рабочем режиме</span>
                <strong>{workingStatusItems.length}</strong>
              </div>
              <div className="ops-attention-list">
                {workingStatusItems.map((item) => (
                  <span className={`ops-attention-row ${item.tone}`} key={item.label}>
                    <span className="ops-attention-dot" aria-hidden="true" />
                    <span className="ops-attention-main">
                      <strong>{item.label}</strong>
                      <span className="ops-attention-detail">{item.detail}</span>
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="panel-card compact-panel ops-card ops-active-modules-card">
          <div className="panel-title">
            <h2>Активные модули сервисов</h2>
            <span className="pill">
              {activeModuleCount}/{totalModuleCount}
            </span>
          </div>

          <div className="ops-module-list scroll-list" tabIndex={0} role="region" aria-label="Список активных модулей">
            {activeServices.length > 0 ? activeServices.map((service) => {
              const status = serviceDataStatus(service);
              return (
                <div className="ops-module-row" key={service.id ?? service.title}>
                  <div>
                    <strong>{service.title ?? service.id ?? "Модуль"}</strong>
                    <span>{service.id ?? "—"}</span>
                  </div>
                  <span className={`pill tiny ${status.tone}`} title={status.text}>
                    {status.kind === "checked" ? routeCountLabel(serviceRouteCount(service)) : status.label}
                  </span>
                </div>
              );
            }) : (
              <div className="empty-state">Нет данных по активным модулям сервисов.</div>
            )}
          </div>

          {broadRiskModules.length > 0 && (
            <div className="ops-warning-strip">
              <InfoTip
                className="ops-status-row-tip ops-warning-tip"
                label="Что требует внимания: широкие модули сервисов"
                text={broadRiskHelp}
              >
                <span className="ops-attention-row warn">
                  <span className="ops-attention-dot" aria-hidden="true" />
                  <span className="ops-attention-main">
                    <strong>Широкие модули сервисов</strong>
                    <span className="ops-attention-detail">{broadRiskTitle}</span>
                  </span>
                  <span className="ops-attention-help" aria-hidden="true">i</span>
                </span>
              </InfoTip>
            </div>
          )}
        </section>

        <section className="panel-card compact-panel ops-card ops-update-card">
          <div className="panel-title">
            <h2>Последнее обновление</h2>
            <span className={`pill ${statusClass(lastUpdateOk)}`}>
              {lastUpdateOk === false ? "ошибка" : lastUpdateOk === true ? "успешно" : "нет данных"}
            </span>
          </div>

          <div className="ops-update-list" tabIndex={0} role="region" aria-label="Результат сбора">
            {lastUpdateOk === false && <div className="action-status-box warn">{lastError}</div>}
            <div className="ops-update-row">
              <span>Время</span>
              <strong>{formatDate(latestEvent?.time ?? lastStatus?.updated_at ?? lastStatus?.time)}</strong>
            </div>
            <div className="ops-update-row">
              <span>Запуск</span>
              <strong>{latestEvent ? triggerLabel(latestEvent.trigger) : "—"}</strong>
            </div>
            <div className="ops-update-row">
              <span>Источник/режим</span>
              <strong>{selectedSource}</strong>
            </div>
            <div className="ops-update-row">
              <span>Итоговый список</span>
              <strong>{routeValue(baseUpdateCount)}</strong>
            </div>
            <div className="ops-update-row">
              <span>Маршруты модулей сервисов</span>
              <strong>{routeValue(moduleRoutesCount)}</strong>
            </div>
            <div className="ops-update-row">
              <span>Опубликовано всего</span>
              <strong>{routeValue(publishedCount)}</strong>
            </div>
            <div className="ops-update-row">
              <span>Добавлено</span>
              <strong>{lastUpdateOk ? routeValue(latestEvent?.added ?? lastStatus?.apply?.added) : "—"}</strong>
            </div>
            <div className="ops-update-row">
              <span>Удалено</span>
              <strong>{lastUpdateOk ? routeValue(latestEvent?.deleted ?? lastStatus?.apply?.deleted) : "—"}</strong>
            </div>
          </div>
        </section>

        <section className="panel-card compact-panel ops-card ops-events-card">
          <div className="panel-title">
            <h2>Последние события</h2>
            <span className="pill">{formatRuUnit(portalEvents.length, "событие", "события", "событий")}</span>
          </div>

          <div className="list scroll-list ops-events-list" tabIndex={0} role="region" aria-label="Журнал последних событий">
            {recentEvents.map((item) => (
                <div className={`service-job-row ${item.tone}`} key={item.id}>
                  <div className="service-job-main">
                  <strong>{item.title}</strong>
                  <span>{item.subtitle}</span>
                </div>
                <div className="service-job-meta">
                  <span className={`pill tiny ${item.tone}`}>{item.statusLabel}</span>
                  <span>{item.summary}</span>
                </div>
              </div>
            ))}
            {!recentEvents.length && <div className="empty-state">Событий пока нет.</div>}
          </div>
        </section>
      </div>
    </motion.div>
  );
}
