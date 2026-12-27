import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JobsResponse } from "./components/useModuleJobs";
import {
  IconApps,
  IconArchive,
  IconClock,
  IconLogout,
  IconRouter,
  IconChevronDown,
  IconDatabase,
  IconHistory,
  IconLayoutDashboard,
  IconRefresh,
  IconRoute,
  IconShieldCheck,
  IconStethoscope,
} from "@tabler/icons-react";
import { ApiError, type AuthState, apiFetch, apiReadiness, clearAuth, login, logout, restoreSession } from "./api/client";
import type {
  DiagnosticsResponse,
  SourcesResponse,
  UpdateHistoryResponse,
  ServerResourcesResponse,
  RuntimeSettingsResponse,
} from "./types/api";
import { useProductUpdate } from "./components/ProductUpdate";
import { useProductUpdates, type ProductUpdatesResponse } from "./components/useProductUpdates";
import type { PortalData, ServicesResponse, ActivePage } from "./types/portal";
import { serviceState, bgpView, publishedTotal } from "./lib/status";
import { PRODUCT_VERSION, formatProductVersion, productUpdateNotice } from "./lib/updates";
import {
  getStoredPortalTimeZone,
  storePortalTimeZone,
  formatDate,
  formatBytes,
  formatDurationSeconds,
  formatCompactUptime,
  formatPercent,
} from "./lib/format";
import { Brand } from "./components/Brand";
import { TimeSettingsModal, RouteAutoUpdateModal } from "./components/Settings";
import { BackupModal } from "./components/BackupModal";
import { PublicationControl } from "./components/PublicationControl";
import { LoginScreen } from "./pages/LoginScreen";
import { Dashboard } from "./pages/Dashboard";
import { SourcesPage } from "./pages/SourcesPage";
import { RoutesPage } from "./pages/RoutesPage";
import { DiagnosticsPage } from "./pages/DiagnosticsPage";
import { HistoryPage } from "./pages/HistoryPage";
import { ServicesPage } from "./pages/ServicesPage";
import { CommunitiesPage } from "./pages/CommunitiesPage";
import { UpdatesPage } from "./pages/UpdatesPage";
import { MikroTikPage } from "./pages/MikroTikPage";

const iconProps = {
  size: 18,
  stroke: 1.85
};

const navItems: Array<{ id: ActivePage; title: string; icon: React.ReactNode }> = [
  { id: "dashboard", title: "Дашборд", icon: <IconLayoutDashboard {...iconProps} /> },
  { id: "sources", title: "Источники маршрутов", icon: <IconDatabase {...iconProps} /> },
  { id: "services", title: "Модули сервисов", icon: <IconApps {...iconProps} /> },
  { id: "routes", title: "Маршруты", icon: <IconRoute {...iconProps} /> },
  { id: "communities", title: "Комьюнити", icon: <IconShieldCheck {...iconProps} /> },
  { id: "diagnostics", title: "Подключения", icon: <IconStethoscope {...iconProps} /> },
  { id: "mikrotik", title: "Для MikroTik", icon: <IconRouter {...iconProps} /> },
  { id: "history", title: "История", icon: <IconHistory {...iconProps} /> }
];

function AppShell({
  activePage,
  setActivePage,
  auth,
  publicationLocked,
  onPublicationChanged,
  data,
  productUpdates,
  children,
  portalTimeLabel,
  timeZone,
  onOpenTimeSettings,
  onOpenRouteAutoUpdate,
  onOpenBackup,
  onLogout
}: {
  activePage: ActivePage;
  setActivePage: (page: ActivePage) => void;
  auth: AuthState;
  publicationLocked: boolean;
  onPublicationChanged: () => void;
  data: PortalData;
  productUpdates: ProductUpdatesResponse | null;
  children: React.ReactNode;
  portalTimeLabel: string;
  timeZone: string;
  onOpenTimeSettings: () => void;
  onOpenRouteAutoUpdate: () => void;
  onOpenBackup: () => void;
  onLogout: () => void;
}) {
  const pageTitle = activePage === "updates" ? "Обновления" : navItems.find((item) => item.id === activePage)?.title ?? "Дашборд";
  const safeEnv = data.diagnostics?.safe_env ?? {};
  const localAs = String(safeEnv.LOCAL_AS ?? "—");
  const configuredServiceHost = String(safeEnv.THE333_BIND_IP ?? "").trim();
  const serviceHost = configuredServiceHost && configuredServiceHost !== "0.0.0.0"
    ? configuredServiceHost
    : window.location.hostname;
  const portalEndpoint = window.location.host || `${serviceHost}:8090`;
  const backendEndpoint = `${serviceHost}:8088`;
  const updateNotice = productUpdateNotice(productUpdates);
  const currentProductVersion = formatProductVersion(
    productUpdates?.current_version ?? PRODUCT_VERSION,
    productUpdates?.current_channel ?? "beta"
  );
  const updateNoticeLabel = updateNotice
    ? `+NEW ${formatProductVersion(updateNotice.version, updateNotice.channel)}`
    : productUpdates?.manifest_url && !productUpdates?.manifest_unavailable
      ? "актуально"
      : "проверка недоступна";
  const routeAutoUpdate = data.runtimeSettings?.route_auto_update;
  const runtimeContainers = data.serverResources?.runtime?.containers ?? [];
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [activePage]);

  const resources = data.serverResources;
  const stats = [
    { label: "CPU", value: resources?.cpu.used_percent },
    { label: "RAM", value: resources?.ram.used_percent },
    { label: "Диск", value: resources?.disk.used_percent },
  ];
  const state = serviceState(data);
  return (
    <div className="console" data-page={activePage}>
      <aside className="rail">
        <div className="rail-brand">
          <Brand />
          <button type="button" className="mobile-update-button" title="Открыть обновления"
            onClick={() => setActivePage("updates")}>
            <IconRefresh size={16} />{updateNotice ? updateNoticeLabel : currentProductVersion}
          </button>
        </div>
        <nav className="rail-nav" aria-label="Разделы портала">
          {navItems.map((item) => (
            <button type="button" key={item.id} className={`nav-item ${activePage === item.id ? "active" : ""}`}
              aria-current={activePage === item.id ? "page" : undefined} onClick={() => setActivePage(item.id)}>
              {item.icon}{item.title}
            </button>
          ))}
        </nav>
        <div className="rail-bottom">
          <div className="sidebar-runtime-grid">
            <div className="rail-line"><span>Сервис</span><strong className={state.tone}>{state.label}</strong></div>
            <div className="rail-line"><span>BGP</span><strong className={bgpView(data).healthy ? "ok" : "warn"}>{bgpView(data).label}</strong></div>
            <div className="rail-line"><span>Маршруты</span><strong>{publishedTotal(data)}</strong></div>
            <div className="rail-gauges">
              {stats.map(({ label, value }) => (
                <div key={label} title={label === "Диск" && resources?.disk ? `Свободно: ${formatBytes(resources.disk.free_bytes)}` : undefined}>
                  <span>{label}</span>
                  <strong>{formatPercent(value)}</strong>
                  {typeof value === "number" && <meter aria-label={label} value={value} min={0} max={100} />}
                </div>
              ))}
            </div>
            <details className="rail-runtime">
              <summary>Система и Uptime <IconChevronDown size={14} /></summary>
              <dl>
                <dt>ASN</dt><dd>{localAs}</dd>
                <dt>Портал</dt><dd>{portalEndpoint}</dd>
                <dt>Backend</dt><dd>{backendEndpoint}</dd>
                <dt>Свободно</dt><dd>{resources?.disk ? formatBytes(resources.disk.free_bytes) : "—"}</dd>
              </dl>
              {runtimeContainers.length > 0 ? runtimeContainers.map(c =>
                <div className="rail-line" key={c.key}>{c.label}
                  <strong className={c.status === "running" && c.health !== "unhealthy" ? "ok" : "bad"}>
                    {formatCompactUptime(c.uptime_seconds)}
                  </strong>
                </div>) : <span>Uptime недоступен</span>}
            </details>
          </div>
          <div className="rail-tools">
            <button className="rail-action" type="button" onClick={onOpenRouteAutoUpdate}
              title="Настройки автообновления маршрутов">
              <IconClock size={17} />
              <span>Автообновление маршрутов<small>{routeAutoUpdate ? routeAutoUpdate.enabled ? formatDurationSeconds(routeAutoUpdate.interval_seconds) : "выключено" : "нет данных"}</small></span>
            </button>
            <button className={`rail-action sidebar-update-button ${updateNotice ? "has-update" : ""}`}
              type="button" onClick={() => setActivePage("updates")} title="Открыть страницу обновлений портала"
              aria-current={activePage === "updates" ? "page" : undefined}>
              <IconRefresh size={17} />
              <span>Обновления <small>{currentProductVersion} · {updateNoticeLabel}</small></span>
            </button>
            <button className="rail-action" type="button" onClick={onOpenBackup} title="Бэкап и восстановление">
              <IconArchive size={17} />Бэкап
            </button>
            <button className="rail-action" type="button" onClick={onLogout} title="Завершить текущую сессию">
              <IconLogout size={17} />Выйти
            </button>
          </div>
        </div>
      </aside>

      <main className="workspace">
        <header className="workspace-head">
          <h1>{pageTitle}</h1>
          <button className="zone-clock" type="button" title={`Часовой пояс: ${timeZone}`}
            aria-label={`Настроить время портала: ${portalTimeLabel}, ${timeZone}`} onClick={onOpenTimeSettings}>
            <IconClock size={17} />{portalTimeLabel}
          </button>
          <PublicationControl auth={auth} locked={publicationLocked} onChanged={onPublicationChanged} />
        </header>
        {children}
      </main>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const productUpdate = useProductUpdate(auth, setAuth);
  const availableUpdates = useProductUpdates(auth, productUpdate.locked);
  const updateLocked = useRef(false);
  updateLocked.current = productUpdate.locked;
  const [authReady, setAuthReady] = useState(false);
  const [activePage, setActivePage] = useState<ActivePage>("dashboard");
  const [data, setData] = useState<PortalData>({
    ready: null,
    diagnostics: null,
    sources: null,
    history: null,
    services: null,
    serverResources: null,
    runtimeSettings: null,
    jobs: null
  });
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadGeneration = useRef(0);
  const lastResponses = useRef<Record<string, string>>({});
  const detailed = activePage === "diagnostics" || activePage === "mikrotik";
  const [timeZone, setTimeZoneState] = useState(() => getStoredPortalTimeZone());
  const [timeSettingsOpen, setTimeSettingsOpen] = useState(false);
  const [routeAutoUpdateOpen, setRouteAutoUpdateOpen] = useState(false);
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    void restoreSession()
      .then((session) => {
        if (!cancelled) setAuth(session);
      })
      .catch((error) => {
        if (!cancelled && error instanceof ApiError && error.status !== 401) {
          setLoginError("Не удалось проверить текущую сессию. Повтори попытку.");
        }
      })
      .finally(() => {
        if (!cancelled) setAuthReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadData = useCallback(async () => {
    if (!auth) {
      lastResponses.current = {};
      return;
    }
    if (updateLocked.current) return;

    const generation = ++loadGeneration.current;
    const options = { signal: AbortSignal.timeout(15_000) };
    const results = await Promise.allSettled([
      apiReadiness(auth, options),
      apiFetch<DiagnosticsResponse>("/api/diagnostics", auth, detailed ? options : {
        ...options, headers: { "X-The333-Diagnostics": "compact" }
      }),
      apiFetch<SourcesResponse>("/api/sources", auth, options),
      apiFetch<UpdateHistoryResponse>("/api/update-history", auth, options),
      apiFetch<ServicesResponse>("/api/services", auth, options),
      apiFetch<ServerResourcesResponse>("/api/server-resources", auth, options),
      apiFetch<RuntimeSettingsResponse>("/api/runtime-settings", auth, options),
      apiFetch<JobsResponse>("/api/jobs?limit=30", auth, options)
    ]);
    if (generation !== loadGeneration.current || updateLocked.current) return;
    if (results.some((result) => result.status === "rejected" && result.reason instanceof ApiError && result.reason.status === 401)) {
      setLoginError("Сессия завершена. Войди в портал снова.");
      clearAuth();
      setAuth(null);
      return;
    }
    const value = <T,>(result: PromiseSettledResult<T>): T | null => result.status === "fulfilled" ? result.value : null;
    const [ready, diagnostics, sources, history, services, serverResources, runtimeSettings, jobs] = results;
    setData({ ready: value(ready), diagnostics: value(diagnostics), sources: value(sources),
      history: value(history), services: value(services), serverResources: value(serverResources),
      runtimeSettings: value(runtimeSettings), jobs: value(jobs) });
    const labels = ["готовность", "диагностика", "источники", "история", "модули", "ресурсы VM", "расписания", "задачи"];
    const failures = results.flatMap((result, index) => {
      const label = labels[index];
      if (result.status === "fulfilled") {
        lastResponses.current[label] = new Date().toISOString();
        return [];
      }
      const previous = lastResponses.current[label];
      return [previous ? `${label} (последний ответ: ${formatDate(previous)})` : label];
    });
    setLoadError(failures.length ? `Нет свежих данных: ${failures.join(", ")}. Проверка повторится автоматически.` : null);
    setLoginError(null);
  }, [auth, detailed]);

  useEffect(() => {
    void loadData();
    const timer = window.setInterval(() => void loadData(), 30000);
    return () => { window.clearInterval(timer); loadGeneration.current += 1; };
  }, [loadData]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let activeElement: HTMLElement | null = null;
    let startX = 0;
    let startScrollLeft = 0;
    let moved = false;

    const stopDrag = () => {
      if (!activeElement) return;

      activeElement.classList.remove("is-scroll-dragging");
      document.body.classList.remove("scroll-drag-active");
      activeElement = null;

      window.setTimeout(() => {
        moved = false;
      }, 0);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;

      const target = event.target as HTMLElement | null;
      const element = target?.closest(".scroll-drag-x") as HTMLElement | null;

      if (!element || element.scrollWidth <= element.clientWidth + 2) return;

      event.preventDefault();
      activeElement = element;
      startX = event.clientX;
      startScrollLeft = element.scrollLeft;
      moved = false;
      activeElement.classList.add("is-scroll-dragging");
      document.body.classList.add("scroll-drag-active");
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!activeElement) return;

      const deltaX = event.clientX - startX;
      if (Math.abs(deltaX) < 1) return;

      event.preventDefault();
      moved = true;
      activeElement.scrollLeft = startScrollLeft - deltaX;
    };

    const onClick = (event: MouseEvent) => {
      if (!moved) return;

      event.preventDefault();
      event.stopPropagation();
      moved = false;
    };

    const onWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      const element = target?.closest(".scroll-drag-x") as HTMLElement | null;

      if (!element || element.scrollWidth <= element.clientWidth + 2) return;

      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;

      event.preventDefault();
      element.scrollLeft += delta;
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", stopDrag, true);
    document.addEventListener("pointercancel", stopDrag, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("wheel", onWheel, { capture: true, passive: false });

    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", stopDrag, true);
      document.removeEventListener("pointercancel", stopDrag, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("wheel", onWheel, true);
      document.body.classList.remove("scroll-drag-active");
    };
  }, []);

  const setTimeZone = (nextTimeZone: string) => {
    storePortalTimeZone(nextTimeZone);
    setTimeZoneState(nextTimeZone);
    setNowTick(Date.now());
  };

  const onLogin = async (password: string) => {
    try {
      const nextAuth = await login(password);
      setAuth(nextAuth);
      setLoginError(null);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        setLoginError("Слишком много попыток входа. Подожди несколько минут и попробуй снова.");
        return false;
      }
      if (error instanceof ApiError && error.status === 401) {
        setLoginError("Неверный пароль.");
        return false;
      }
      setLoginError("Не удалось войти. Проверь доступность портала и повтори попытку.");
      return false;
    }
  };

  const onLogout = async () => {
    if (auth) {
      try {
        await logout(auth);
      } catch {
        // Clear the local state even when the backend is unavailable.
      }
    }
    clearAuth();
    setAuth(null);
  };

  const page = useMemo(() => {
    if (activePage === "dashboard") {
      return (
        <Dashboard data={data} navigate={setActivePage} />
      );
    }

    if (activePage === "sources") {
      if (!auth) return null;
      return <SourcesPage data={data} auth={auth} onRefresh={loadData} />;
    }

    if (activePage === "services") {
      if (!auth) return null;
      return <ServicesPage auth={auth} data={data} onRefresh={loadData} onOpenAutoUpdate={() => setRouteAutoUpdateOpen(true)} />;
    }

    if (activePage === "routes") {
      if (!auth) return null;
      return (
        <RoutesPage
          auth={auth}
          runtimeSettings={data.runtimeSettings}
          onOpenAutoUpdate={() => setRouteAutoUpdateOpen(true)}
        />
      );
    }
    if (activePage === "communities") {
      if (!auth) return null;
      return <CommunitiesPage auth={auth} onRefresh={loadData} />;
    }
    if (activePage === "diagnostics") return <DiagnosticsPage data={data} auth={auth} />;
    if (activePage === "mikrotik") return <MikroTikPage data={data} />;
    if (activePage === "history") return <HistoryPage data={data} />;
    if (activePage === "updates") {
      if (!auth) return null;
      return <UpdatesPage auth={auth} updates={availableUpdates.updates} checking={availableUpdates.checking}
        error={availableUpdates.error} onRefresh={availableUpdates.refresh} onStart={productUpdate.start} />;
    }

    return null;
  }, [activePage, auth, data, loadData, productUpdate.start,
    availableUpdates.updates, availableUpdates.checking, availableUpdates.error, availableUpdates.refresh]);

  if (!authReady) {
    return <div className="app" aria-busy="true" />;
  }

  if (!auth) {
    return <LoginScreen onLogin={onLogin} error={loginError} />;
  }

  const portalTimeLabel = formatDate(new Date(nowTick).toISOString(), timeZone);

  return (
    <>
      <AppShell
        activePage={activePage}
        setActivePage={setActivePage}
        auth={auth}
        publicationLocked={productUpdate.locked}
        onPublicationChanged={() => void loadData()}
        data={data}
        productUpdates={availableUpdates.updates}
        portalTimeLabel={portalTimeLabel}
        timeZone={timeZone}
        onOpenTimeSettings={() => setTimeSettingsOpen(true)}
        onOpenRouteAutoUpdate={() => setRouteAutoUpdateOpen(true)}
        onOpenBackup={() => setBackupModalOpen(true)}
        onLogout={onLogout}
      >
        {loadError && <div className="action-status-box ops-action-status" role="alert">{loadError}</div>}
        {page}
      </AppShell>

      {productUpdate.view}

      {timeSettingsOpen && (
        <TimeSettingsModal
          timeZone={timeZone}
          onChange={setTimeZone}
          onClose={() => setTimeSettingsOpen(false)}
        />
      )}

      {routeAutoUpdateOpen && (
        <RouteAutoUpdateModal
          auth={auth}
          current={data.runtimeSettings}
          onSaved={(runtimeSettings) => setData((current) => ({ ...current, runtimeSettings }))}
          onClose={() => setRouteAutoUpdateOpen(false)}
        />
      )}

      {backupModalOpen && (
        <BackupModal
          auth={auth}
          onClose={() => setBackupModalOpen(false)}
          onRefresh={loadData}
        />
      )}
    </>
  );
}
