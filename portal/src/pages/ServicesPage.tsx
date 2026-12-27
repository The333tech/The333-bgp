import { DialogPanel } from "../components/ui/DialogPanel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { jobIsActive, jobStatusLabel, useModuleJobs, type JobStartResponse } from "../components/useModuleJobs";
import {
  IconApps,
  IconArrowUpRight,
  IconClock,
  IconArrowsExchange,
  IconChevronRight,
  IconHistory,
  IconRefresh,
  IconRoute,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { ApiError, type AuthState, apiFetch } from "../api/client";
import {
  countProviderWarnings,
  countServiceErrors,
  countServiceWarnings,
  serviceCoverageProfile,
  serviceDataStatus,
  serviceRouteCount,
} from "../components/serviceStatusLogic";
import type {
  PortalData,
  ServiceCatalogItem,
  ServicesResponse,
  ServiceNoticeTone,
  ServiceNotice,
  ServiceCandidate,
  ServiceCandidatesResponse,
  ServiceCandidateImportResponse,
  ServiceRemoveResponse,
  ServiceSortMode,
  CandidateSortMode,
  ServiceResolveResponse,
  ServiceApplyPreviewResponse,
} from "../types/portal";
import {
  publicationState,
  publishedTotal,
  serviceEnabled,
  countServiceProviders,
  getServiceRuntime,
  countCacheWarnings,
  countCacheErrors,
  formatServiceNumber,
} from "../lib/status";
import {
  formatDate,
  formatRuUnit,
  routeCountLabel,
  formatCount,
  formatDurationSeconds,
  routeScheduleLabel,
} from "../lib/format";
import { InfoTip, HelpButton, IssueBadge } from "../components/ui/Hints";
import { RouteTaskProgress, jobEventTime, ModuleJobResult, ModulePreview, ModuleDataRow, reviewPayload } from "../components/RouteTasks";
import {
  serviceCategoryClass,
  serviceCategoryLabel,
  serviceSearchText,
  serviceCandidateSearchText,
  compareServiceCandidate,
  candidateRiskTone,
  compareServiceTitle,
  providerIssueText,
  serviceIssueText,
  providerSummary,
  previewRuntime,
} from "../lib/serviceCatalog";
import { ProviderDataDetails } from "../components/ProviderDataDetails";
import { PaginationControl, useCardPages } from "../components/ui/Pagination";

const SERVICE_PREVIEW_HELP = "Сравнение текущей публикации и полного расчёта с учётом модулей, Community и исключений. Маршруты не меняются.";
const SERVICE_APPLY_HELP = "С предпросмотром применяется подтверждённый набор. Без него запускается новый сбор. Перед публикацией сервер проверяет ограничения.";

const SERVICE_TOGGLE_HELP = `Включить/выключить модуль сервиса:
1. Меняет только service_state.json;
2. НЕ применяет маршруты автоматически;
3. Для публикации изменений открой блок «Центр задач»;
4. Нажми «Предпросмотр маршрутов модулей», затем «Применить маршруты модулей».`;

const SERVICE_RESOLVE_HELP = `Предпросмотр одного модуля сервиса:
1. Считает маршруты только выбранного модуля сервиса;
2. Показывает провайдеры, предупреждения и первые маршруты;
3. НЕ включает модуль;
4. НЕ применяет маршруты.`;

const SERVICE_SOURCE_AUTO_HELP = "Автообновление проверяет выбранный источник по расписанию. Ручное обновление запрашивает его сейчас. Публикация маршрутов выполняется отдельно.";

const SERVICE_CANDIDATE_IMPORT_HELP = `Добавить найденный сервис:
1. Создаёт или восстанавливает модуль в пользовательском каталоге;
2. Если модуль был исключён, возвращает его с прежними провайдерами;
3. Добавляет модуль выключенным;
4. Маршруты НЕ применяются автоматически;
5. Для публикации нужно включить модуль, затем сделать предпросмотр и применение маршрутов.`;

export function ServicesPage({ auth, data, onOpenAutoUpdate, onRefresh }: {
  auth: AuthState;
  data: PortalData;
  onOpenAutoUpdate: () => void;
  onRefresh: () => Promise<void>;
}) {
  const [services, setServices] = useState<ServicesResponse | null>(null);
  const [candidates, setCandidates] = useState<ServiceCandidatesResponse | null>(null);
  const [resolveResult, setResolveResult] = useState<ServiceResolveResponse | null>(null);
  const [previewError, setPreviewError] = useState<{ id: string; message: string } | null>(null);
  const [serviceLoadError, setServiceLoadError] = useState<string | null>(null);
  const [applyPreview, setApplyPreview] = useState<ServiceApplyPreviewResponse | null>(null);
  const [serviceQuery, setServiceQuery] = useState("");
  const [serviceCategory, setServiceCategory] = useState("all");
  const [serviceSort, setServiceSort] = useState<ServiceSortMode>("enabled");
  const [candidateQuery, setCandidateQuery] = useState("");
  const [candidateCategory, setCandidateCategory] = useState("all");
  const [candidateSort, setCandidateSort] = useState<CandidateSortMode>("new");
  const [discovery, setDiscovery] = useState(false);
  const [candidateDetailsId, setCandidateDetailsId] = useState<string | null>(null);
  const [serviceDetailsId, setServiceDetailsId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [previewStartedAt, setPreviewStartedAt] = useState<string | null>(null);
  const [applyPreviewError, setApplyPreviewError] = useState<string | null>(null);
  const [candidateNotice, setCandidateNotice] = useState<ServiceNotice | null>(null);
  const [catalogNotice, setCatalogNotice] = useState<ServiceNotice | null>(null);
  const [taskCenterNotice, setTaskCenterNotice] = useState<ServiceNotice | null>(null);

  const makeNotice = (tone: ServiceNoticeTone, text: string): ServiceNotice => ({
    tone,
    text,
    pulseKey: Date.now()
  });

  const loadServices = useCallback(async () => {
    try {
      const payload = await apiFetch<ServicesResponse>("/api/services", auth, { signal: AbortSignal.timeout(15_000) });
      if (!payload.ok) throw new Error("Сервер не подтвердил данные модулей");
      setServices(payload);
      setServiceLoadError(null);
    } catch (error) {
      setServiceLoadError(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }, [auth]);

  const [candidateLoadFailed, setCandidateLoadFailed] = useState(false);
  const loadCandidates = useCallback(async () => {
    try {
      const payload = await apiFetch<ServiceCandidatesResponse>("/api/services/candidates", auth, { signal: AbortSignal.timeout(15_000) });
      setCandidates(payload);
      setCandidateLoadFailed(false);
    } catch (error) {
      setCandidateLoadFailed(true);
      throw error;
    }
  }, [auth]);

  useEffect(() => {
    void Promise.allSettled([loadServices(), loadCandidates()]);
  }, [loadCandidates, loadServices]);

  useEffect(() => {
    if (!candidates?.auto || !candidates.next_check) return;
    const due = Date.parse(candidates.next_check);
    if (!Number.isFinite(due)) return;
    const timer = window.setTimeout(() => { void loadCandidates().catch(() => {}); },
      Math.min(2147483647, Math.max(60_000, due - Date.now() + 65_000)));
    return () => window.clearTimeout(timer);
  }, [candidates, loadCandidates]);

  useEffect(() => {
    if (!applyPreview) return;
    const timer = window.setTimeout(() => {
      setApplyPreview(null);
      setApplyPreviewError("Срок расчёта истёк. Повторите предпросмотр перед применением.");
    }, applyPreview.expires_in_seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [applyPreview]);

  const previewGeneration = useRef(0);
  const invalidatePreview = useCallback(() => {
    previewGeneration.current++;
    setApplyPreview(null);
    setApplyPreviewError(null);
    setTaskCenterNotice(null);
  }, []);
  const refreshData = useCallback(() => {
    void Promise.allSettled([loadServices(), loadCandidates(), onRefresh()]);
  }, [loadCandidates, loadServices, onRefresh]);
  const { jobs, issue, checking, checkedAt, check, accept } = useModuleJobs(auth, invalidatePreview, refreshData);
  const offline = issue !== null;
  const activeJobs = jobs?.filter(jobIsActive) ?? [];
  const completed = (jobs?.filter(job => !jobIsActive(job)) ?? [])
    .sort((a, b) => (Date.parse(jobEventTime(b) ?? "") || 0) - (Date.parse(jobEventTime(a) ?? "") || 0));
  const schedule = data.runtimeSettings?.route_auto_update;
  const publication = data.ready || data.diagnostics ? publicationState(data) : "unknown";
  const scheduledRun = schedule?.schedule_state === "running";
  const lastChange = data.history?.history.at(-1);
  const revision = lastChange?.operation_id || lastChange?.time;
  const seenRevision = useRef(revision);
  useEffect(() => {
    // Scheduled collections take the route lock but do not appear in /api/jobs.
    const changed = revision && seenRevision.current && revision !== seenRevision.current;
    if (revision) seenRevision.current = revision;
    if (scheduledRun || changed) invalidatePreview();
    if (changed && lastChange?.trigger === "auto") {
      void Promise.allSettled([loadServices(), loadCandidates()]);
    }
  }, [scheduledRun, revision, lastChange?.trigger, invalidatePreview, loadServices, loadCandidates]);
  const awaitingJobs = jobs === null || offline;
  const updating = Boolean(busyAction) || activeJobs.length > 0 || scheduledRun;
  const blocked = updating || awaitingJobs || !services?.ok || Boolean(serviceLoadError);
  const catalogRef = useRef<HTMLDivElement>(null);
  const tasksRef = useRef<HTMLElement>(null);

  function showCatalog(sort: ServiceSortMode) {
    setDiscovery(false);
    setServiceCategory("all");
    setServiceQuery("");
    catalogPages.reset();
    setServiceSort(sort);
    catalogRef.current?.focus({ preventScroll: true });
    catalogRef.current?.scrollIntoView({ block: "start" });
  }

  const catalog = services?.catalog ?? [];
  const enabledCount = catalog.filter((service) => serviceEnabled(services, service.id)).length;
  const cache = services?.cache;
  const cacheRouteCount = cache?.final_count;
  const cacheWarnings = countCacheWarnings(services);
  const cacheErrors = countCacheErrors(services);
  const sourceRefreshSources = useMemo(() => {
    return Object.values(services?.source_refresh?.sources ?? {}).sort((a, b) => a.label.localeCompare(b.label, "ru"));
  }, [services]);
  const normalizedServiceQuery = serviceQuery.trim().toLowerCase();
  const serviceCategories = useMemo(() => {
    return [...new Set(catalog.map((service) => service.category ?? "service"))]
      .sort((a, b) => serviceCategoryLabel(a).localeCompare(serviceCategoryLabel(b), "ru"));
  }, [catalog]);
  const filteredCatalog = useMemo(() => {
    const result = catalog.filter((service) => {
      const categoryMatches = serviceCategory === "all" || (service.category ?? "service") === serviceCategory;
      const queryMatches = !normalizedServiceQuery || serviceSearchText(service).includes(normalizedServiceQuery);
      return categoryMatches && queryMatches;
    });

    return [...result].sort((a, b) => {
      const runtimeA = getServiceRuntime(services, a.id);
      const runtimeB = getServiceRuntime(services, b.id);
      const enabledA = serviceEnabled(services, a.id);
      const enabledB = serviceEnabled(services, b.id);
      const routesA = serviceRouteCount(runtimeA) ?? -1;
      const routesB = serviceRouteCount(runtimeB) ?? -1;
      const issuesA = countServiceErrors(runtimeA) + countServiceWarnings(runtimeA);
      const issuesB = countServiceErrors(runtimeB) + countServiceWarnings(runtimeB);

      if (serviceSort === "za") return compareServiceTitle(b, a);
      if (serviceSort === "enabled") return Number(enabledB) - Number(enabledA) || compareServiceTitle(a, b);
      if (serviceSort === "routes-desc") return routesB - routesA || compareServiceTitle(a, b);
      if (serviceSort === "routes-asc") return routesA - routesB || compareServiceTitle(a, b);
      if (serviceSort === "issues") return issuesB - issuesA || compareServiceTitle(a, b);

      return compareServiceTitle(a, b);
    });
  }, [catalog, normalizedServiceQuery, serviceCategory, serviceSort, services]);
  const candidateCatalog = candidates?.candidates ?? [];
  const normalizedCandidateQuery = candidateQuery.trim().toLowerCase();
  const candidateCategories = useMemo(() => {
    return [...new Set(candidateCatalog.map((candidate) => candidate.category ?? "service"))]
      .sort((a, b) => serviceCategoryLabel(a).localeCompare(serviceCategoryLabel(b), "ru"));
  }, [candidateCatalog]);
  const filteredCandidates = useMemo(() => {
    const result = candidateCatalog.filter((candidate) => {
      const categoryMatches = candidateCategory === "all" || (candidate.category ?? "service") === candidateCategory;
      const queryMatches = !normalizedCandidateQuery || serviceCandidateSearchText(candidate).includes(normalizedCandidateQuery);
      return categoryMatches && queryMatches;
    });

    return [...result].sort((a, b) => {
      const importableA = a.importable !== false;
      const importableB = b.importable !== false;

      if (candidateSort === "existing") return Number(!importableB) - Number(!importableA) || compareServiceCandidate(a, b);
      if (candidateSort === "az") return (a.title ?? a.id).localeCompare(b.title ?? b.id, "ru");
      if (candidateSort === "za") return (b.title ?? b.id).localeCompare(a.title ?? a.id, "ru");
      if (candidateSort === "score") return Number(b.score ?? 0) - Number(a.score ?? 0) || compareServiceCandidate(a, b);

      const latest = (item: ServiceCandidate) => !!item.first_seen && item.first_seen === candidates?.last_refresh && item.importable;
      return Number(!!latest(b)) - Number(!!latest(a)) || Number(importableB) - Number(importableA) || compareServiceCandidate(a, b);
    });
  }, [candidateCatalog, candidateCategory, candidateSort, normalizedCandidateQuery, candidates?.last_refresh]);
  const foundPages = useCardPages("discovery", filteredCandidates, [candidateCategory, candidateSort, normalizedCandidateQuery]);
  const catalogPages = useCardPages("catalog", filteredCatalog, [serviceCategory, serviceSort, normalizedServiceQuery]);

  const selectedService = serviceDetailsId
    ? catalog.find((service) => service.id === serviceDetailsId) ?? null
    : null;
  const selectedCandidate = candidateDetailsId
    ? candidateCatalog.find((candidate) => candidate.id === candidateDetailsId) ?? null
    : null;
  const selectedResolveResult = resolveResult?.id === selectedService?.id ? resolveResult : null;
  const selectedServiceRuntime = selectedResolveResult
    ? previewRuntime(selectedResolveResult)
    : selectedService ? getServiceRuntime(services, selectedService.id) : undefined;
  const selectedServiceEnabled = selectedService ? serviceEnabled(services, selectedService.id) : false;
  const selectedServiceProviders = selectedServiceRuntime?.providers?.length
    ? selectedServiceRuntime.providers : selectedService?.providers ?? [];
  const selectedDataStatus = serviceDataStatus(selectedServiceRuntime);
  const selectedServicePreviewLoading = selectedService ? busyAction === `preview:${selectedService.id}` : false;

  const previewService = async (serviceId: string) => {
    try {
      setServiceDetailsId(serviceId);
      setPreviewError(null);
      if (resolveResult?.id !== serviceId) setResolveResult(null);
      setBusyAction(`preview:${serviceId}`);
      setCatalogNotice(makeNotice("warn", `Считаю предпросмотр модуля ${serviceId}. Результат появится в открытом окне параметров.`));

      const payload = await apiFetch<ServiceResolveResponse>(
        `/api/services/resolve/${encodeURIComponent(serviceId)}`,
        auth,
        { method: "POST" }
      );

      setResolveResult(payload);
      const status = serviceDataStatus(previewRuntime(payload));
      setCatalogNotice(
        makeNotice(
          status.tone === "neutral" ? "warn" : status.tone,
          `Предпросмотр ${serviceId}: ${status.label}, ${payload.final_count ?? "—"} маршрутов. ${status.text}`
        )
      );
    } catch (error) {
      setPreviewError({ id: serviceId, message: error instanceof Error ? error.message : String(error) });
      setCatalogNotice(makeNotice("bad", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusyAction(null);
    }
  };

  const setServiceEnabled = async (serviceId: string, enabled: boolean) => {
    const verb = enabled ? "включить" : "выключить";

    if (!confirm(`${verb[0].toUpperCase()}${verb.slice(1)} модуль "${serviceId}"? Маршруты НЕ будут применены автоматически.`)) {
      setCatalogNotice(makeNotice("info", "Действие отменено."));
      return;
    }

    try {
      setBusyAction(`toggle:${serviceId}`);
      setCatalogNotice(makeNotice("warn", `${enabled ? "Включаю" : "Выключаю"} модуль ${serviceId}...`));

      await apiFetch<Record<string, unknown>>("/api/services/set-enabled", auth, {
        method: "POST",
        body: JSON.stringify({ id: serviceId, enabled })
      });

      invalidatePreview();
      await loadServices();
      setCatalogNotice(
        makeNotice(
          "warn",
          `${catalog.find(item => item.id === serviceId)?.title || serviceId}: модуль ${enabled ? "включён" : "выключен"}. Сохранение не запускает публикацию.`
        )
      );
    } catch (error) {
      setCatalogNotice(makeNotice("bad", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusyAction(null);
    }
  };

  const setSourceRefreshAuto = async (kind: string, enabled: boolean) => {
    try {
      setBusyAction(`source-auto:${kind}`);
      setTaskCenterNotice(makeNotice("warn", `${enabled ? "Включаю" : "Выключаю"} автообновление ${kind}...`));

      await apiFetch<Record<string, unknown>>(`/api/services/source-refresh/${encodeURIComponent(kind)}/auto`, auth, {
        method: "POST",
        body: JSON.stringify({ enabled })
      });

      await loadServices();
      setTaskCenterNotice(makeNotice("ok", `Автообновление ${kind} ${enabled ? "включено" : "выключено"}.`));
    } catch (error) {
      setTaskCenterNotice(makeNotice("bad", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusyAction(null);
    }
  };

  const setCandidateAuto = async (enabled: boolean) => {
    try {
      setBusyAction("candidate-auto");
      setTaskCenterNotice(makeNotice("warn", `${enabled ? "Включаю" : "Выключаю"} автообновление каталога найденных сервисов...`));

      await apiFetch<Record<string, unknown>>("/api/services/candidates/auto", auth, {
        method: "POST",
        body: JSON.stringify({ enabled })
      });

      await loadCandidates();
      setTaskCenterNotice(makeNotice("ok", `Автообновление каталога найденных сервисов ${enabled ? "включено" : "выключено"}.`));
    } catch (error) {
      setTaskCenterNotice(makeNotice("bad", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusyAction(null);
    }
  };

  const importCandidate = async (candidate: ServiceCandidate) => {
    const importVerb = candidate.restorable ? "В каталог" : "Добавить";

    if (!confirm(`${importVerb} "${candidate.title ?? candidate.id}" в каталог модулей сервисов? Модуль будет добавлен выключенным, маршруты НЕ будут применены автоматически.`)) {
      setCandidateNotice(makeNotice("info", "Добавление кандидата отменено."));
      return;
    }

    try {
      setBusyAction(`candidate-import:${candidate.id}`);
      setCandidateNotice(makeNotice("warn", `${candidate.restorable ? "Возвращаю" : "Добавляю"} ${candidate.title ?? candidate.id} в каталог модулей сервисов...`));

      const payload = await apiFetch<ServiceCandidateImportResponse>("/api/services/candidates/import", auth, {
        method: "POST",
        body: JSON.stringify({ ids: [candidate.id], enabled: false })
      });

      invalidatePreview();
      await Promise.all([loadServices(), loadCandidates()]);

      const imported = payload.imported?.[0];
      setCandidateNotice(
        makeNotice(
          imported ? "ok" : "bad",
          imported
            ? `${imported.title ?? imported.id} ${candidate.restorable ? "возвращён" : "добавлен"} в каталог выключенным. После включения маршруты публикуются через «Центр задач»: сначала предпросмотр, затем применение.`
            : `Кандидат не добавлен: ${payload.skipped?.[0]?.reason ?? "неизвестная причина"}.`
        )
      );
    } catch (error) {
      setCandidateNotice(makeNotice("bad", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusyAction(null);
    }
  };

  const removeServiceFromCatalog = async (service: ServiceCatalogItem) => {
    if (!confirm(`Исключить "${service.title ?? service.id}" из каталога модулей сервисов? Модуль будет перенесён в «Найденные сервисы», GoBGP RIB не изменится до отдельного применения маршрутов.`)) {
      setCatalogNotice(makeNotice("info", "Исключение модуля отменено."));
      return;
    }

    try {
      setBusyAction(`remove:${service.id}`);
      setCatalogNotice(makeNotice("warn", `Исключаю ${service.title ?? service.id} из каталога...`));

      const payload = await apiFetch<ServiceRemoveResponse>("/api/services/remove", auth, {
        method: "POST",
        body: JSON.stringify({ ids: [service.id], auto_discovered_only: false })
      });

      invalidatePreview();
      await Promise.all([loadServices(), loadCandidates()]);
      if (serviceDetailsId === service.id) setServiceDetailsId(null);

      const removed = payload.removed?.[0];
      setCatalogNotice(
        makeNotice(
          removed ? "warn" : "bad",
          removed
            ? `${removed.title ?? removed.id} исключён из каталога. Для удаления его маршрутов из публикации открой «Центр задач»: сначала предпросмотр, затем применение.`
            : `Модуль не исключён: ${payload.skipped?.[0]?.reason ?? "неизвестная причина"}.`
        )
      );
    } catch (error) {
      setCatalogNotice(makeNotice("bad", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusyAction(null);
    }
  };

  const submitJob = async (action: string, url: string, preview?: ServiceApplyPreviewResponse) => {
    if (busyAction || awaitingJobs) return;
    setBusyAction(action);
    invalidatePreview();
    try {
      const result = await apiFetch<JobStartResponse>(url, auth, { method: "POST", body: preview ? JSON.stringify(reviewPayload(preview)) : undefined, signal: AbortSignal.timeout(15_000) });
      accept(result);
    } catch (error) {
      setTaskCenterNotice(makeNotice("bad", error instanceof ApiError
        ? error.message : "Нет подтверждения от сервера. Проверьте статус задачи перед повторным запуском."));
      await check();
    } finally {
      setBusyAction(null);
    }
  };

  const loadApplyPreview = async () => {
    if (blocked) return;
    invalidatePreview();
    const generation = previewGeneration.current;
    setPreviewStartedAt(new Date().toISOString());
    setBusyAction("apply-preview");
    try {
      const payload = await apiFetch<ServiceApplyPreviewResponse>("/api/services/apply-preview", auth);
      if (generation !== previewGeneration.current) return;
      const diff = payload.diff_vs_current_advertised;
      const counts = [payload.current_advertised?.count, payload.final?.count, diff?.add_count, diff?.delete_count];
      if (!payload.ok || !/^[a-f0-9]{32}$/.test(payload.preview_id) ||
          !Number.isSafeInteger(payload.expires_in_seconds) || payload.expires_in_seconds <= 0 || !counts.every(value => Number.isSafeInteger(value) && value >= 0) ||
          payload.current_advertised.count + diff.add_count - diff.delete_count !== payload.final.count) {
        setApplyPreviewError("Сервер вернул неполный расчёт. Повторите предпросмотр.");
        return;
      }
      setApplyPreview(payload);
    } catch (error) {
      if (generation !== previewGeneration.current) return;
      setApplyPreviewError(error instanceof ApiError && error.status < 500
        ? error.message : "Не удалось получить предпросмотр. Проверьте связь с сервером и повторите расчёт.");
    } finally {
      setBusyAction(null);
    }
  };

  const modulesDisabled = applyPreview?.service_routes_enabled === false ||
    String(data.diagnostics?.safe_env?.SERVICE_ROUTES_ENABLED).toLowerCase() === "false";
  const pendingExclusions = schedule?.schedule_state === "exclusions";
  const applyBlocked = blocked || publication !== "publishing" || !!applyPreviewError || !!applyPreview?.blocked_reason || modulesDisabled || pendingExclusions;
  const applyUpdate = () => {
    if (applyBlocked) return;
    const diff = applyPreview?.diff_vs_current_advertised;
    const estimate = diff
      ? `По предпросмотру: добавить ${diff.add_count}, удалить ${diff.delete_count}. Сменить Community: ${diff.attribute_count ?? 0}. Повторного сбора не будет.`
      : "Изменения не рассчитаны. Собрать свежие данные и применить без предпросмотра?";
    const change = applyPreview?.change;
    const question = change?.requires_approval
      ? `Подтвердить значительное изменение?\nОхват IPv4: +${formatCount(change.coverage_added_addresses)} / −${formatCount(change.coverage_removed_addresses)} адресов.`
      : "Применить маршруты?";
    if (!confirm(`${question}\n\n${estimate}`)) return;
    void submitJob("apply-update", "/api/update/job", applyPreview ?? undefined);
  };

  const cacheKnown = cache?.service_stats != null && cache.ok !== false;
  const previewing = busyAction === "apply-preview";
  const recent = completed[0];
  const showLatest = !awaitingJobs && !updating && !applyPreview && !applyPreviewError && !!recent;
  const history = completed.slice(showLatest ? 1 : 0, (showLatest ? 1 : 0) + 10);
  const pending = busyAction === "apply-update" || busyAction?.startsWith("source-refresh:") || busyAction === "candidate-refresh";
  const candidateError = candidates?.sources?.find(item => item.error)?.error;

  return (
    <motion.div className="dashboard services-page" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
      <div className="module-strip">
        <button type="button" onClick={() => showCatalog("enabled")} disabled={!services}>
          <span>Включено модулей <IconArrowUpRight size={15}/></span>
          <strong>{services ? `${enabledCount} из ${catalog.length}` : "—"}</strong>
          <small>Каталог модулей</small>
        </button>
        <button type="button" onClick={() => showCatalog("routes-desc")} disabled={!services}>
          <span>Маршруты модулей <IconArrowUpRight size={15}/></span>
          <strong>{formatCount(cacheRouteCount)}</strong>
          <small>{cache?.time ? `Расчёт: ${formatDate(cache.time)}` : "Нет даты расчёта"}</small>
        </button>
        <button type="button" onClick={() => showCatalog("issues")} disabled={!services}>
          <span>Диагностика <IconArrowUpRight size={15}/></span>
          <strong className={cache?.ok === false || cacheErrors ? "task-error" : cacheWarnings ? "task-warning" : ""}>
            {cache?.ok === false ? "Сбой расчёта" : cacheKnown ? formatRuUnit(cacheErrors, "ошибка", "ошибки", "ошибок") : "Нет данных"}
          </strong>
          <small>{cacheKnown ? formatRuUnit(cacheWarnings, "предупреждение", "предупреждения", "предупреждений") : "Последний расчёт"}</small>
        </button>
        <button type="button" onClick={onOpenAutoUpdate}>
          <span>Автосбор маршрутов <IconClock size={15}/></span>
          <strong>{schedule ? schedule.enabled ? formatDurationSeconds(schedule.interval_seconds) : "Выключен" : "Нет данных"}</strong>
          <small>{schedule?.enabled && (schedule.next_run_at || schedule.schedule_state) ? routeScheduleLabel(schedule) : "Настройки расписания"}</small>
        </button>
      </div>

      <div className="module-operations">
        <section className="service-jobs-panel" aria-label="Центр задач" ref={tasksRef} tabIndex={-1}>
          <div className="task-line">
            <h2>Центр задач</h2>
            <div className="task-sync">
              {offline ? "Нет свежего статуса" : checkedAt && `Проверено в ${formatDate(checkedAt).split(",")[0]}`}
              <button type="button" className="task-refresh" aria-label="Обновить статус задач" disabled={checking}
                title="Обновить статус задач" onClick={() => {
                  void check();
                  if (serviceLoadError || candidateLoadFailed || scheduledRun || publication === "unknown") refreshData();
                }}>
                <IconRefresh size={17} aria-hidden="true"/>
              </button>
            </div>
          </div>

          {publication !== "publishing" && (
            <div className="task-warning" role="status">{publication === "unknown"
              ? "Нет данных о публикации BGP. Применение недоступно."
              : publication === "paused"
              ? "Публикация BGP приостановлена. Доступен только предпросмотр маршрутов."
              : "Состояние паузы BGP не подтверждено. Применение недоступно."}</div>
          )}
          {modulesDisabled && applyPreview?.service_routes_enabled !== false &&
            <div className="task-warning" role="status">Публикация модулей отключена на сервере.</div>}
          {pendingExclusions && <div className="task-warning" role="status">Сначала завершите изменение исключений в разделе «Маршруты».</div>}
          {serviceLoadError && <div role="alert" className="task-error">Нет свежих данных модулей. Обновите статус перед расчётом.</div>}
          {offline ? (
            <div className="task-warning" role="alert">
              {issue === "unconfirmed" ? "Сервер не подтвердил статус задачи. Не запускайте её повторно."
                : activeJobs.length ? "Показан последний известный этап." : "Не удалось проверить задачи."} Проверка повторится автоматически.
              <button type="button" disabled={checking} className="task-retry" onClick={check}>Проверить сейчас</button>
            </div>
          ) : !jobs ? <div role="status">Проверяем состояние задач…</div> : null}
          {taskCenterNotice && <div className={`task-notice ${taskCenterNotice.tone}`} role="status">{taskCenterNotice.text}</div>}

          {scheduledRun && <div className="task-live" role="status">
            <strong>Идёт сбор маршрутов по расписанию</strong>
            <span>Ручной запуск будет доступен после завершения сбора.</span>
          </div>}
          {previewing && (
            <div className="task-live">
              <strong>Расчёт изменений маршрутов</strong>
              <RouteTaskProgress job={{ id: "preview", kind: "service_apply_preview", title: "Предпросмотр маршрутов модулей", started_at: previewStartedAt }} pollingFailed={false} />
            </div>
          )}
          {pending && <div role="status">Ждём подтверждения запуска…</div>}
          {activeJobs.map(job => (
            <div className="service-job-row task-live" key={job.id}>
              <div className="task-line">
                <strong>{job.title || "Задача модулей"}</strong>
                <span className="task-warning">{offline ? "Статус не подтверждён" : jobStatusLabel(job.status)}</span>
              </div>
              {job.stage && <span>{job.stage}</span>}
              {job.status === "running" && issue !== "unconfirmed" && <RouteTaskProgress job={job} pollingFailed={offline}/>}
              {job.status === "queued" && job.cancellable && (
                <button className="small-action-button" type="button" disabled={offline || !!busyAction}
                  onClick={() => submitJob(`job-cancel:${job.id}`, `/api/jobs/${encodeURIComponent(job.id)}/cancel`)}>Отменить до запуска</button>
              )}
            </div>
          ))}
          {applyPreviewError && <div className="service-job-row bad task-error" role="alert">{applyPreviewError}</div>}
          {applyPreview && <ModulePreview preview={applyPreview}/>}
          {showLatest && <div className="task-last" role="status">
            <span>Последняя ручная операция</span>
            <ModuleJobResult job={recent}/>
          </div>}
          {!blocked && !recent && !applyPreviewError && !applyPreview && (
            <div className="task-idle">
              <IconRoute size={26} stroke={1.6} aria-hidden="true"/>
              <div><strong>{publication === "publishing" && data.ready?.advertised_count != null
                ? `Опубликовано маршрутов: ${publishedTotal(data)}` : "Можно проверить изменения"}</strong>
                <span>Предпросмотр покажет, какие маршруты добавятся и какие уйдут. Публикация не изменится.</span>
              </div>
            </div>
          )}
          <div className="task-actions">
            <HelpButton className={applyPreview && !applyBlocked ? "ghost-button" : "primary-button"} disabled={blocked}
              label="Предпросмотр маршрутов модулей"
              onClick={loadApplyPreview} helpLabel="Предпросмотр маршрутов модулей" helpText={SERVICE_PREVIEW_HELP}>
              <IconSearch size={16} aria-hidden="true"/>Предпросмотр
            </HelpButton>
            <HelpButton className={applyPreview && !applyBlocked ? "primary-button" : "ghost-button"} disabled={applyBlocked}
              label="Применить маршруты модулей"
              onClick={applyUpdate} helpLabel="Применение маршрутов модулей" helpText={SERVICE_APPLY_HELP}>
              <IconArrowsExchange size={17} aria-hidden="true"/>Применить маршруты
            </HelpButton>
          </div>
          {history.length > 0 && (
            <details className="task-disclosure task-history">
              <summary><IconChevronRight size={15}/><IconHistory size={16}/> {showLatest ? "Предыдущие операции" : "Завершённые операции"} · {history.length}</summary>
              {history.map(job => <ModuleJobResult key={job.id} job={job}/>)}
            </details>
          )}
        </section>

        <section className="module-feeds" aria-label="Данные модулей">
          <div className="task-line"><h2>Данные модулей</h2>
            <InfoTip label="Справка: обновление данных модулей" text={SERVICE_SOURCE_AUTO_HELP}/>
          </div>
          <span>Обновление данных не меняет опубликованные маршруты.</span>
          {sourceRefreshSources.map(source => {
            const status = source.last_status;
            return (
              <ModuleDataRow key={source.kind} label={source.label} auto={source.auto} updated={source.last_refresh}
                failed={status?.ok === false || !!status?.errors_count} warning={status?.ok !== false && !status?.errors_count && !!status?.warnings_count}
                active={activeJobs.some(job => job.key === `service_source_refresh:${source.kind}`)}
                disabled={blocked}
                toggle={() => setSourceRefreshAuto(source.kind, !source.auto)}
                refresh={() => submitJob(`source-refresh:${source.kind}`, `/api/services/source-refresh/${encodeURIComponent(source.kind)}/job`)}>
                {source.description && <span className="feed-description">{source.description}</span>}
                <span>Проверено источников: {formatCount(status?.providers_checked)}</span>
                <span>Маршрутов: {formatCount(status?.accepted)}</span>
                <span>Ошибок: {formatCount(status?.errors_count)}</span>
                <span>Предупреждений: {formatCount(status?.warnings_count)}</span>
                {status?.errors?.[0] && <span className="task-error feed-description">{status.errors[0]}</span>}
              </ModuleDataRow>
            );
          })}
          {candidateLoadFailed && <div className="task-error" role="alert">Нет свежих данных найденных сервисов.</div>}
          {candidates && <ModuleDataRow label="Поиск новых сервисов" auto={candidates.auto} updated={candidates.last_refresh}
            active={activeJobs.some(job => job.kind === "service_candidates_refresh")}
            failed={!candidates.ok || !!candidateError}
            disabled={blocked || candidateLoadFailed}
            toggle={() => setCandidateAuto(!candidates.auto)}
            refresh={() => submitJob("candidate-refresh", "/api/services/candidates/refresh/job")}>
            <span className="feed-description">Поиск в Geosite не включает найденные сервисы автоматически.</span>
            <span>Всего: {formatCount(candidates.total_count)}</span>
            <span>Доступно: {formatCount(candidates.importable_count)}</span>
            {candidates.has_baseline && <span>Новых за проверку: {formatCount(candidates.new_count)}</span>}
            {candidates.auto && <span>Следующая проверка: {candidates.next_check ? formatDate(candidates.next_check) : "ожидается"}</span>}
            {!candidates.ok && <span className="bad">Проверка не удалась. {candidates.last_refresh ? "Показан сохранённый список." : "Свежего списка нет."}</span>}
            {candidateError && <span className="task-error feed-description">{candidateError}</span>}
          </ModuleDataRow>}
          {!candidates && !candidateLoadFailed && <span>Загрузка данных…</span>}
          {cache && <details className="task-disclosure">
            <summary><IconChevronRight size={15}/>Как объединены маршруты</summary>
            <div className="task-figures">
              <span>До агрегации: {formatCount(cache.unique_before_aggregation)}</span>
              <span>После: {formatCount(cacheRouteCount)}</span>
              <span>Агрегация: {cache.aggregate == null ? "нет данных" : cache.aggregate ? "включена" : "выключена"}</span>
            </div>
          </details>}
        </section>
      </div>

      <div className="panel-card compact-panel module-library" ref={catalogRef} tabIndex={-1}>
        <div className="module-views" role="group" aria-label="Списки сервисов">
          <button type="button" aria-pressed={!discovery} onClick={() => setDiscovery(false)}>
            <IconApps size={17} aria-hidden="true"/>Каталог модулей <span>{services ? catalog.length : "—"}</span>
          </button>
          <button type="button" aria-pressed={discovery} onClick={() => setDiscovery(true)}>
            <IconSearch size={17} aria-hidden="true"/>Найденные сервисы <span>{candidates ? candidateCatalog.length : "—"}</span>
          </button>
        </div>
      {discovery ? <div className="service-candidates-panel">
        <div className="panel-subtitle">Новые сервисы добавляются в каталог выключенными.</div>

        {candidateNotice && (
          <div key={candidateNotice.pulseKey} className={`service-inline-notice ${candidateNotice.tone}`}>
            {candidateNotice.text}
          </div>
        )}

        {candidateCatalog.length > 0 && <>
        <div className="service-filter-bar">
          <label className="route-search-field service-search-field">
            <IconSearch size={17} stroke={2} />
            <input
              value={candidateQuery}
              onChange={(event) => setCandidateQuery(event.target.value)}
              aria-label="Поиск по найденным сервисам, типу или geosite-коду"
              placeholder="Поиск по найденным"
            />
          </label>

          <label className="route-limit-field service-sort-field">
            <span>Сортировка</span>
            <select className="select-input" value={candidateSort} onChange={(event) => setCandidateSort(event.target.value as CandidateSortMode)}>
              <option value="new">Сначала новые</option>
              <option value="existing">Сначала в каталоге</option>
              <option value="score">По важности</option>
              <option value="az">A → Z</option>
              <option value="za">Z → A</option>
            </select>
          </label>
        </div>

        {candidates && <div className="service-candidate-status">
          <span>Источник: {candidates?.sources?.[0]?.name ?? "v2fly/domain-list-community"}</span>
          <span>Последний успешный поиск: {candidates?.last_refresh ? formatDate(candidates.last_refresh) : "ещё не было"}</span>
          <span>Авто: {candidates.auto == null ? "нет данных" : candidates.auto ? "включено" : "выключено"}</span>
          {candidates.has_baseline && <span>Новых за проверку: {formatCount(candidates.new_count)}</span>}
          {candidates.auto && candidates.next_check && <span>Далее: {formatDate(candidates.next_check)}</span>}
          <span>Добавление в каталог вручную</span>
          {candidates?.sources?.[0]?.error && <span className="bad">Ошибка источника: {candidates.sources[0].error}</span>}
        </div>}

        <div className="service-category-toolbar">
          <div className="service-category-filter" aria-label="Фильтр кандидатов по типу сервиса">
            <button
              className={`service-category-filter-button ${candidateCategory === "all" ? "active" : ""}`}
              type="button"
              onClick={() => setCandidateCategory("all")}
            >
              Все
            </button>
            {candidateCategories.map((category) => (
              <button
                key={category}
                className={`service-category-filter-button ${candidateCategory === category ? "active" : ""} ${serviceCategoryClass(category)}`}
                type="button"
                onClick={() => setCandidateCategory(category)}
              >
                {serviceCategoryLabel(category)}
              </button>
            ))}
          </div>

          <PaginationControl {...foundPages.controls} />
        </div>

        <div className="service-candidate-scroll" ref={foundPages.scrollRef}>
          <div className="service-grid service-compact-grid service-candidate-grid">
            {foundPages.items.map((candidate) => {
              const riskTone = candidateRiskTone(candidate);
              const candidateStatusLabel = candidate.restorable
                ? "Был в каталоге"
                : candidate.importable === false
                  ? "Есть"
                  : candidate.first_seen && candidate.first_seen === candidates?.last_refresh ? "Новый" : "Доступен";
              const candidateStatusClass = candidate.importable === false
                ? "disabled"
                : candidate.restorable
                  ? "restored"
                  : "enabled ok";
              const candidateProviderCount =
                typeof candidate.providers_count === "number"
                  ? candidate.providers_count
                  : candidate.provider
                    ? 1
                    : 0;

              return (
                <article className={`service-compact-card service-candidate-card ${candidate.importable === false ? "disabled" : "enabled"} ${candidate.restorable ? "restorable" : ""} ${riskTone}`} key={candidate.id}>
                  <div className="service-compact-head">
                    <div>
                      <div className="table-main">{candidate.title ?? candidate.id}</div>
                      <div className="table-sub">geosite:{candidate.source_code ?? candidate.id}</div>
                    </div>
                    <span className={`service-power-badge ${candidateStatusClass}`}>
                      {candidateStatusLabel}
                    </span>
                  </div>

                  <div className="service-compact-description">{candidate.description ?? "Кандидат модуля сервиса из Geosite."}</div>

                  <div className="service-meta-row service-compact-meta">
                    <span className={`pill tiny service-category-pill ${serviceCategoryClass(candidate.category)}`}>
                      {serviceCategoryLabel(candidate.category)}
                    </span>
                    <span className="pill tiny">
                      {formatRuUnit(candidateProviderCount, "провайдер", "провайдера", "провайдеров")}
                    </span>
                    <span className={`pill tiny quality-profile-pill ${riskTone}`}>
                      {candidate.risk?.label ?? "точный"}
                    </span>
                    <span className="pill tiny service-id-pill">
                      score {candidate.score ?? "—"}
                    </span>
                  </div>

                  <div className="candidate-risk-text">{candidate.risk?.reason ?? "Риск не определён."}</div>

                  <div className="row-actions service-row-actions">
                    <HelpButton
                      className="small-action-button"
                      onClick={() => setCandidateDetailsId(candidate.id)}
                      helpLabel={`Параметры найденного сервиса ${candidate.title ?? candidate.id}`}
                      helpText={`Предпросмотр найденного сервиса:
1. Показывает source-код Geosite, URL и профиль риска;
2. Не добавляет сервис в каталог;
3. Не применяет маршруты.`}
                    >
                      Параметры
                    </HelpButton>
                    <HelpButton
                      className={candidate.importable === false ? "small-action-button" : "small-action-button candidate-add-button"}
                      disabled={candidate.importable === false || blocked || candidateLoadFailed}
                      onClick={() => importCandidate(candidate)}
                      helpLabel="Что значит добавить найденный сервис"
                      helpText={SERVICE_CANDIDATE_IMPORT_HELP}
                    >
                      {candidate.importable === false ? "В каталоге" : candidate.restorable ? "В каталог" : "Добавить"}
                    </HelpButton>
                  </div>
                </article>
              );
            })}
          </div>
        </div>

        </>}
        {!filteredCandidates.length && (
          <div className="route-empty-state service-empty-state">
            {candidateLoadFailed || candidateError || candidates?.ok === false
              ? "Не удалось получить список найденных сервисов."
              : !candidates ? "Получаем список сервисов…"
              : candidateCatalog.length ? "Нет совпадений по заданным фильтрам."
              : candidates.last_refresh ? "Новых сервисов не найдено." : "Поиск новых сервисов ещё не выполнялся."}
            {candidateCatalog.length ? (
              <button type="button" className="ghost-button" onClick={() => { setCandidateCategory("all"); setCandidateQuery(""); }}>
                Сбросить фильтры
              </button>
            ) : candidateLoadFailed ? (
              <button type="button" className="ghost-button" onClick={() => void loadCandidates().catch(() => {})}>Повторить загрузку</button>
            ) : candidates && (
              <button type="button" className="ghost-button" disabled={blocked}
                onClick={() => submitJob("candidate-refresh", "/api/services/candidates/refresh/job")}>
                <IconRefresh size={16}/>Поиск новых сервисов
              </button>
            )}
          </div>
        )}
      </div> : <div className="service-catalog-panel">
        <div className="panel-subtitle">Изменения вступят в силу при следующем применении маршрутов.</div>

        {catalogNotice && (
          <div key={catalogNotice.pulseKey} className={`service-inline-notice ${catalogNotice.tone}`}>
            {catalogNotice.text}
            {catalogNotice.tone === "warn" && !busyAction && (
              <button type="button" className="task-retry" onClick={() => {
                tasksRef.current?.focus({ preventScroll: true });
                tasksRef.current?.scrollIntoView({ block: "nearest" });
              }}>К задачам</button>
            )}
          </div>
        )}

        <div className="service-filter-bar">
          <label className="route-search-field service-search-field">
            <IconSearch size={17} stroke={2} />
            <input
              value={serviceQuery}
              onChange={(event) => setServiceQuery(event.target.value)}
              aria-label="Поиск по сервисам, типу, домену или провайдеру"
              placeholder="Поиск по каталогу"
            />
          </label>

          <label className="route-limit-field service-sort-field">
            <span>Сортировка</span>
            <select className="select-input" value={serviceSort} onChange={(event) => setServiceSort(event.target.value as ServiceSortMode)}>
              <option value="az">A → Z</option>
              <option value="za">Z → A</option>
              <option value="enabled">Сначала включённые</option>
              <option value="routes-desc">Больше маршрутов</option>
              <option value="routes-asc">Меньше маршрутов</option>
              <option value="issues">Сначала внимание</option>
            </select>
          </label>
        </div>


        <div className="service-category-toolbar">
          <div className="service-category-filter" aria-label="Фильтр по типу сервиса">
            <button
              className={`service-category-filter-button ${serviceCategory === "all" ? "active" : ""}`}
              type="button"
              onClick={() => setServiceCategory("all")}
            >
              Все
            </button>
            {serviceCategories.map((category) => (
              <button
                key={category}
                className={`service-category-filter-button ${serviceCategory === category ? "active" : ""} ${serviceCategoryClass(category)}`}
                type="button"
                onClick={() => setServiceCategory(category)}
              >
                {serviceCategoryLabel(category)}
              </button>
            ))}
          </div>

          <PaginationControl {...catalogPages.controls} />
        </div>

        <div className="service-scroll-shell" ref={catalogPages.scrollRef}>
          {serviceLoadError && (
            <div className="service-inline-notice bad" role="alert">
              Не удалось получить данные модулей: {serviceLoadError}.
              {services ? " Показаны последние полученные данные; новая проверка не подтверждена." : " Состояние модулей неизвестно."}
            </div>
          )}
          <div className="service-grid service-compact-grid">
        {catalogPages.items.map((service) => {
          const enabled = serviceEnabled(services, service.id);
          const runtime = getServiceRuntime(services, service.id);
          const dataStatus = serviceDataStatus(runtime);
          const runtimeWarnings = countServiceWarnings(runtime);
          const runtimeErrors = countServiceErrors(runtime);
          const providersToRender = runtime?.providers ?? service.providers ?? [];
          const routeCount = serviceRouteCount(runtime);
          const coverage = serviceCoverageProfile(service, runtime);

          return (
            <article className={`service-compact-card ${enabled ? "enabled" : "disabled"} ${coverage.broad ? "broad-service" : ""}`} key={service.id}>
              <div className="service-compact-head">
                <div>
                  <div className="table-main">{service.title ?? service.id}</div>
                  <div className="table-sub">{service.id}</div>
                </div>
                <span className={`service-power-badge ${enabled ? `enabled ${dataStatus.tone}` : "disabled"}`}>
                  {enabled ? "Вкл" : "Выкл"}
                </span>
              </div>

              <div className="service-compact-description">{service.description ?? "—"}</div>

              <div className="service-meta-row service-compact-meta">
                <span className={`pill tiny service-category-pill ${serviceCategoryClass(service.category)}`}>
                  {serviceCategoryLabel(service.category)}
                </span>
                <span className="pill tiny">
                  {formatRuUnit(providersToRender.length || countServiceProviders(service), "провайдер", "провайдера", "провайдеров")}
                </span>
                <span className="pill tiny service-route-pill">{routeCountLabel(routeCount)}</span>
                <span
                  className={`pill tiny quality-profile-pill ${coverage.tone}`}
                  title={`Охват: ${coverage.text}`}
                >
                  {coverage.label}
                </span>
                <span className={`pill tiny service-data-status ${dataStatus.tone}`} title={dataStatus.text}>
                  {dataStatus.label}
                </span>
                {runtimeWarnings > 0 && (
                  <IssueBadge
                    tone="warn"
                    count={runtimeWarnings}
                    label={`Предупреждения модуля ${service.id}`}
                    text={serviceIssueText(runtime, service.title ?? service.id)}
                  />
                )}
                {runtimeErrors > 0 && (
                  <IssueBadge
                    tone="bad"
                    count={runtimeErrors}
                    label={`Ошибки модуля ${service.id}`}
                    text={serviceIssueText(runtime, service.title ?? service.id)}
                  />
                )}
              </div>

              <div className="row-actions service-row-actions service-catalog-actions">
                <HelpButton
                  className="small-action-button service-catalog-action-button"
                  onClick={() => setServiceDetailsId(service.id)}
                  helpLabel={`Параметры модуля ${service.id}`}
                  helpText={`Параметры модуля:
1. Открывает полную карточку сервиса;
2. Показывает провайдеры, источники, предупреждения и ошибки;
3. Маршруты не применяются.`}
                >
                  Параметры
                </HelpButton>

                <HelpButton
                  className="small-action-button service-catalog-action-button"
                  disabled={updating}
                  onClick={() => previewService(service.id)}
                  helpLabel="Что делает предпросмотр одного модуля"
                  helpText={SERVICE_RESOLVE_HELP}
                >
                  Предпросмотр
                </HelpButton>

                <HelpButton
                  className="small-action-button service-catalog-action-button"
                  disabled={blocked}
                  onClick={() => setServiceEnabled(service.id, !enabled)}
                  helpLabel="Что значит включить или выключить модуль"
                  helpText={SERVICE_TOGGLE_HELP}
                >
                  {enabled ? "Выключить" : "Включить"}
                </HelpButton>

                <HelpButton
                  className="danger-button service-remove-button service-catalog-action-button"
                  disabled={blocked}
                  onClick={() => removeServiceFromCatalog(service)}
                  helpLabel={`Исключить модуль ${service.id}`}
                  helpText={`Исключение из каталога:
1. Удаляет модуль из пользовательского каталога;
2. Не меняет GoBGP RIB сразу;
3. Переносит модуль в «Найденные сервисы», откуда его можно вернуть;
4. Для фактического изменения маршрутов нужен предпросмотр и применение.`}
                >
                  Исключить
                </HelpButton>
              </div>
            </article>
          );
        })}
          </div>
        </div>

        {!filteredCatalog.length && !serviceLoadError && (
          <div className="route-empty-state service-empty-state">
            {!services ? "Загрузка каталога…" : catalog.length ? "Нет совпадений по заданным фильтрам." : "В каталоге пока нет модулей."}
            {services && (catalog.length ? (
              <button type="button" className="ghost-button" onClick={() => { setServiceCategory("all"); setServiceQuery(""); }}>
                Сбросить фильтры
              </button>
            ) : (
              <button type="button" className="ghost-button" onClick={() => setDiscovery(true)}>Найденные сервисы</button>
            ))}
          </div>
        )}
      </div>}
      </div>

      {selectedCandidate && (
        <DialogPanel className="service-details-modal candidate-details-modal" label={`Предпросмотр ${selectedCandidate.title ?? selectedCandidate.id}`}>
          <div className="panel-title">
            <div>
              <h2>{selectedCandidate.title ?? selectedCandidate.id}</h2>
              <div className="panel-subtitle">
                geosite:{selectedCandidate.source_code ?? selectedCandidate.id} · {serviceCategoryLabel(selectedCandidate.category)}
              </div>
            </div>
            <button
              className="icon-button"
              type="button"
              onClick={() => setCandidateDetailsId(null)}
              aria-label="Закрыть предпросмотр найденного сервиса"
            >
              <IconX size={17} stroke={2.2} />
            </button>
          </div>

          <div className="service-details-summary candidate-details-summary">
            <div>
              <span>Статус</span>
              <strong>{selectedCandidate.restorable ? "можно вернуть" : selectedCandidate.importable === false ? "в каталоге" : "новый"}</strong>
            </div>
            <div>
              <span>Категория</span>
              <strong>{serviceCategoryLabel(selectedCandidate.category)}</strong>
            </div>
            <div>
              <span>Профиль</span>
              <strong>{selectedCandidate.risk?.label ?? "—"}</strong>
            </div>
            <div>
              <span>Score</span>
              <strong>{selectedCandidate.score ?? "—"}</strong>
            </div>
            <div>
              <span>Провайдеров</span>
              <strong>{selectedCandidate.providers_count ?? (selectedCandidate.provider ? 1 : 0)}</strong>
            </div>
          </div>

          <div className="manual-source-help">
            {selectedCandidate.risk?.reason ?? "Риск не определён."}
          </div>

          <div className="service-provider-list service-details-provider-list">
            <div className="service-provider-row">
              <div className="service-provider-head">
                <strong>{selectedCandidate.source_name ?? "v2fly/domain-list-community"}</strong>
                <span>{selectedCandidate.source_kind ?? "geosite"}</span>
              </div>
              <code className="scroll-drag-x" title={selectedCandidate.source_url ?? ""}>
                {selectedCandidate.source_url ?? "URL источника не указан"}
              </code>
            </div>

            <div className="service-provider-row">
              <div className="service-provider-head">
                <strong>{selectedCandidate.provider?.name ?? `v2fly-geosite-${selectedCandidate.id}`}</strong>
                <span>{selectedCandidate.provider?.type ?? "geosite_plain"}</span>
              </div>
              <div className="service-provider-status-row">
                <span className="provider-stat-chip accepted">
                  <span>лимит доменов</span>
                  <strong>{selectedCandidate.provider?.max_domains ?? "—"}</strong>
                </span>
                {selectedCandidate.existing_aliases && selectedCandidate.existing_aliases.length > 0 && (
                  <span className="provider-stat-chip ignored">
                    <span>уже есть</span>
                    <strong>{selectedCandidate.existing_aliases.join(", ")}</strong>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="timezone-actions service-details-actions">
            <button className="ghost-button" type="button" onClick={() => setCandidateDetailsId(null)}>
              Закрыть
            </button>
            <HelpButton
              className={selectedCandidate.importable === false ? "small-action-button" : "small-action-button candidate-add-button"}
              disabled={selectedCandidate.importable === false || blocked || candidateLoadFailed}
              onClick={() => importCandidate(selectedCandidate)}
              helpLabel="Что значит добавить найденный сервис"
              helpText={SERVICE_CANDIDATE_IMPORT_HELP}
            >
              {selectedCandidate.importable === false ? "Уже в каталоге" : selectedCandidate.restorable ? "В каталог" : "Добавить в каталог"}
            </HelpButton>
          </div>
        </DialogPanel>
      )}

      {selectedService && (
        <DialogPanel className="service-details-modal" label={`Параметры ${selectedService.title ?? selectedService.id}`}>
        <div className="panel-title">
          <div>
            <h2>{selectedService.title ?? selectedService.id}</h2>
            <div className="panel-subtitle">
              {selectedService.id} · {serviceCategoryLabel(selectedService.category)}
            </div>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={() => setServiceDetailsId(null)}
            aria-label="Закрыть параметры модуля"
          >
            <IconX size={17} stroke={2.2} />
          </button>
        </div>

        <div className="service-details-summary">
          <div>
            <span>Состояние</span>
            <strong>{selectedServiceEnabled ? "включён" : "выключен"}</strong>
          </div>
          <div>
            <span>Маршрутов</span>
            <strong>{selectedServicePreviewLoading ? "считаю..." : formatServiceNumber(serviceRouteCount(selectedServiceRuntime))}</strong>
          </div>
          <div>
            <span>Провайдеров</span>
            <strong>{selectedServiceProviders.length || countServiceProviders(selectedService)}</strong>
          </div>
          <div>
            <span>Диагностика</span>
            <strong>{selectedDataStatus.kind === "unknown" ? "нет данных" : `${countServiceErrors(selectedServiceRuntime)} / ${countServiceWarnings(selectedServiceRuntime)}`}</strong>
          </div>
        </div>

        <div className="service-meta-row service-details-data-status">
          <span className={`pill tiny ${selectedDataStatus.tone}`} title={selectedDataStatus.text}>{selectedDataStatus.label}</span>
          <span>
            {selectedResolveResult ? "Предпросмотр, не применён" : "Последний расчёт"}
            {` · ${formatDate(selectedResolveResult?.time ?? services?.cache?.time)}`}
          </span>
        </div>

        {previewError?.id === selectedService.id && (
          <div className="service-inline-notice bad" role="alert">
            Проверка не завершена: {previewError.message}.
            {selectedServiceRuntime ? " Ниже показан предыдущий результат, а не новая успешная проверка." : " Успешного результата нет."}
          </div>
        )}

        <div className="manual-source-help">
          {selectedService.description ?? "Описание сервиса не задано."}
        </div>

        {selectedServicePreviewLoading && (
          <div className="service-modal-progress">
            <span>Выполняется предпросмотр модуля</span>
            <strong>{selectedService.id}</strong>
            <small>Сейчас backend резолвит домены и считает итоговые маршруты. Данные ниже обновятся автоматически после завершения.</small>
          </div>
        )}

        <div className="timezone-actions service-details-actions">
          <HelpButton
            className="ghost-button"
            disabled={updating}
            onClick={() => previewService(selectedService.id)}
            helpLabel="Что делает предпросмотр одного модуля"
            helpText={SERVICE_RESOLVE_HELP}
          >
            Предпросмотр
          </HelpButton>
          <HelpButton
            className={selectedServiceEnabled ? "ghost-button" : "primary-button"}
            disabled={blocked}
            onClick={() => setServiceEnabled(selectedService.id, !selectedServiceEnabled)}
            helpLabel="Что значит включить или выключить модуль"
            helpText={SERVICE_TOGGLE_HELP}
          >
            {selectedServiceEnabled ? "Выключить" : "Включить"}
          </HelpButton>
          <HelpButton
            className="danger-button"
            disabled={blocked}
            onClick={() => removeServiceFromCatalog(selectedService)}
            helpLabel={`Исключить модуль ${selectedService.id}`}
            helpText={`Исключение из каталога:
1. Удаляет модуль из пользовательского каталога;
2. Не меняет GoBGP RIB сразу;
3. Переносит модуль в «Найденные сервисы», откуда его можно вернуть;
4. Для фактического изменения маршрутов нужен предпросмотр и применение.`}
          >
            Исключить
          </HelpButton>
        </div>

        {selectedResolveResult && (
          <div className="service-preview-routes service-details-routes">
            {(selectedResolveResult.first_50 ?? []).slice(0, 50).map((route) => (
            <code key={route}>{route}</code>
          ))}
          </div>
        )}

        <div className="service-provider-list service-details-provider-list">
          {selectedServiceProviders.map((provider, index) => (
            <div className="service-provider-row" key={`${selectedService.id}-${provider.name ?? index}`}>
              <div className="service-provider-head">
                <strong>{provider.name ?? `provider-${index + 1}`}</strong>
                <span>{provider.type ?? "unknown"}</span>
              </div>
              <div className="service-provider-status-row">
                <span className="provider-stat-chip accepted">
                  <span>принято</span>
                  <strong>{formatServiceNumber(provider.accepted)}</strong>
                </span>
                <span className="provider-stat-chip ignored">
                  <span>пропущено</span>
                  <strong>{formatServiceNumber(provider.ignored)}</strong>
                </span>
                {countProviderWarnings(provider) > 0 && (
                  <IssueBadge
                    tone="warn"
                    count={countProviderWarnings(provider)}
                    label={`Предупреждения провайдера ${provider.name ?? "provider"}`}
                    text={providerIssueText(provider)}
                  />
                )}
                {(provider.error || provider.source?.error) && (
                  <IssueBadge
                    tone="bad"
                    count={1}
                    label={`Ошибка провайдера ${provider.name ?? "provider"}`}
                    text={providerIssueText(provider)}
                  />
                )}
              </div>
              <ProviderDataDetails provider={provider} />
              <code className="scroll-drag-x" title={providerSummary(provider)}>{providerSummary(provider)}</code>
            </div>
          ))}
        </div>
        </DialogPanel>
      )}
    </motion.div>
  );
}
