import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import { Brand } from "../components/Brand";
import { jobIsActive, jobStatusLabel, type PortalJob } from "../components/useModuleJobs";
import { formatCompactUptime, formatCount, formatBytes, formatPercent } from "../lib/format";
import { useDiagnostics } from "./useDiagnostics";
import "../styles/tokens.css";
import "./diagnostics.css";

const endpoints = [
  ["/status/full", "Состояние сбора маршрутов"],
  ["/api/diagnostics", "Файлы, параметры и GoBGP"],
  ["/api/server-resources", "Процессор, память и диск"],
  ["/api/update-history", "История обновлений"],
  ["/gobgp/neighbor", "Состояние пиров"],
  ["/gobgp/rib", "Таблица маршрутов GoBGP"],
  ["/api/services/source-refresh", "Обновление GeoSite и GeoIP"],
  ["/api/runtime-settings", "Расписание сбора и копирования"],
];
const portal = new URL("/", window.location.origin);
portal.port = "8090";

function Row({ title, note, state, tone = "" }: {
  title: string; note: string; state: string; tone?: string;
}) {
  return <div className="row">
    <div><strong>{title}</strong><span>{note}</span></div>
    <span className={`pill ${tone}`}>{state}</span>
  </div>;
}

function Jobs({ jobs }: { jobs?: PortalJob[] }) {
  const active = jobs?.filter(jobIsActive) ?? [];
  const recent = jobs?.filter(job => !jobIsActive(job)).slice(0, 12) ?? [];
  return <section className="card">
    <div className="card-title">
      <h2>Фоновые задачи</h2>
      <span className={`pill ${active.length || !jobs ? "warn" : ""}`}>
        {!jobs ? "Нет данных" : active.length ? "В работе: " + active.length : "Нет активных"}
      </span>
    </div>
    <div className="list">
      {!jobs && <Row title="Список задач недоступен" note="/api/jobs" state="Нет данных" tone="warn" />}
      {jobs?.length === 0 && <Row title="История пока пуста" note="Фоновых запусков ещё не было" state="0" />}
      {[...active, ...recent].map(job => {
        const date = new Date(job.finished_at || job.started_at || job.created_at || "");
        const when = Number.isFinite(date.getTime()) ? date.toLocaleString("ru-RU") : "";
        const tone = job.status === "failed" ? "bad" : jobIsActive(job) ? "warn" : job.status === "succeeded" ? "ok" : "";
        const progress = jobIsActive(job) && typeof job.progress_percent === "number" ? ` · ${Math.round(job.progress_percent)}%` : "";
        return <Row key={job.id} title={job.title || job.kind || job.id}
          note={[when, job.stage].filter(Boolean).join(" · ")} state={jobStatusLabel(job.status) + progress} tone={tone} />;
      })}
    </div>
  </section>;
}

function RawData({ title, data }: { title: string; data: unknown }) {
  const pre = useRef<HTMLPreElement>(null);
  const [message, setMessage] = useState("");
  const raw = JSON.stringify(data, null, 2);
  async function copy() {
    try {
      await navigator.clipboard.writeText(raw);
      setMessage("Скопировано");
    } catch {
      const selection = window.getSelection();
      if (pre.current && selection) {
        selection.selectAllChildren(pre.current);
        setMessage("Текст выделен. Скопируйте его вручную.");
      } else setMessage("Автоматическое копирование недоступно.");
    }
  }
  return <section className="card raw-card">
    <div className="card-title">
      <h2>{title}</h2>
      <button type="button" className="button" onClick={copy} disabled={!raw}>Копировать</button>
    </div>
    {message && <div role="status" className="status">{message}</div>}
    <pre ref={pre}>{raw ?? "Нет данных"}</pre>
  </section>;
}

function readiness(value: boolean | undefined, yes: string, no: string) {
  if (typeof value !== "boolean") return <strong className="warn">Нет данных</strong>;
  return <strong className={value ? "ok" : "bad"}>{value ? yes : no}</strong>;
}

function Diagnostics() {
  const result = useDiagnostics();
  const { ready, diagnostics, resources, services, jobs, loading, incomplete, checkedAt } = result;
  const env = diagnostics?.safe_env ?? {};
  const containers = resources?.runtime?.containers;
  const uptime = (key: string) => formatCompactUptime(
    Array.isArray(containers) ? containers.find(item => item.key === key)?.uptime_seconds ?? undefined : undefined);
  const modules = services?.catalog ? `${services.cache?.enabled_count ?? "?"}/${services.catalog.length}` : "Нет данных";
  const cpuRam = formatPercent(resources?.cpu?.used_percent) + " / " + formatPercent(resources?.ram?.used_percent);
  const disk = formatPercent(resources?.disk?.used_percent);
  const schedule = env.AUTO_UPDATE == null ? "Нет данных" : env.AUTO_UPDATE ? formatCompactUptime(env.UPDATE_INTERVAL_SECONDS) : "Выключен";
  const common = { Community: String(env.BGP_COMMUNITY ?? "—"), "Модули": modules, "CPU / RAM": cpuRam, "Диск": disk };
  const asn = String(env.LOCAL_AS ?? "—");
  const strip = { ASN: asn, "Сбор маршрутов": schedule, ...common };
  const details = {
    "ASN сервиса": asn, "Источников": formatCount(diagnostics?.sources_count), ...common,
    "Uptime Portal": uptime("portal"), "Uptime Backend": uptime("backend"), "Uptime GoBGP": uptime("gobgp"),
  };
  const rawDiagnostics = diagnostics && {
    ok: diagnostics.ok, gobgp_ready: diagnostics.gobgp_ready, gobgp_rib_count: diagnostics.gobgp_rib_count,
    sources_count: diagnostics.sources_count, advertised_routes_summary: diagnostics.advertised_routes_summary,
    last_good_routes_summary: diagnostics.last_good_routes_summary, safe_env: diagnostics.safe_env,
    files: diagnostics.files, time: diagnostics.time,
  };
  const files = Array.isArray(diagnostics?.files) ? diagnostics.files : [];
  const evidence = ready?.rib_comparison;
  const paused = ready?.publication && ready.publication.mode !== "publishing";
  const synced = !paused && typeof ready?.rib_count === "number" && ready.rib_count === ready.advertised_count && evidence?.matches !== false;
  if (result.unauthorized) return <main className="page"><section className="card">
    <h1>Нужна авторизация</h1><a className="button" href="/">Войти снова</a>
  </section></main>;
  return <main className="page">
    <section className="top">
      <div>
        <div className="brand"><Brand /><small>Backend</small></div>
        <h1>Диагностика сервиса</h1>
        <div className={`status ${incomplete ? "warn" : ""}`} role="status">
          {loading ? "Обновляю данные..." : incomplete ? "Доступны не все данные. Проверка повторится автоматически."
            : "Обновлено в " + new Date(checkedAt).toLocaleTimeString("ru-RU")}
        </div>
      </div>
      <nav className="links">
        <a className="button" id="portalLink" href={portal.href}>Открыть портал</a>
        {["/ready", "/api/diagnostics", "/api/services", "/api/jobs"].map(path =>
          <a className="button" href={path} key={path} target="_blank" rel="noopener">{path}</a>)}
      </nav>
    </section>
    <section className="grid summary">
      <div className="card metric"><span>Backend API</span>{readiness(ready || diagnostics ? true : undefined, "Работает", "Нет ответа")}
        <small>{!ready ? "Нет данных /ready" : ready.ready ? "Проверка готовности пройдена" : "Проверка готовности не пройдена"}</small>
        {!!ready?.errors?.length && <small>{ready.errors.map(error => error === "last status is not ok"
          ? "Последняя операция не выполнена" : error).join("; ")}</small>}</div>
      <div className="card metric"><span>GoBGP</span>{readiness(ready?.gobgp_ready, "Онлайн", "Офлайн")}<small>gRPC API</small></div>
      <div className="card metric"><span>Опубликовано</span><strong className="blue">{formatCount(ready?.advertised_count)}</strong><small>Префиксы сервиса</small></div>
      <div className="card metric"><span>RIB</span><strong className={synced ? "ok" : "warn"}>{formatCount(ready?.rib_count)}</strong>
        <small>{paused ? "Публикация не подтверждена" : ready?.rib_count == null ? "Нет данных" :
          !synced ? "Есть расхождение" : evidence ? "Состав совпадает" : "Количество совпадает"}</small></div>
    </section>
    <section className="ops-strip" aria-label="Системная информация backend">
      {Object.entries(strip).map(([name, value]) => <div key={name} className="ops-cell"><span>{name}</span><strong>{value}</strong></div>)}
    </section>
    <section className="card compact diagnostics-card">
      <div className="card-title"><h2>Диагностика API</h2><span className="pill">Только чтение</span></div>
      <div className="endpoint-grid">
        {endpoints.map(([path, label]) => <a key={path} className="endpoint-link" href={path} target="_blank" rel="noopener">
          <strong>{path}</strong><span>{label}</span>
        </a>)}
      </div>
    </section>
    <section className="grid main-grid">
      <div className="grid">
        <section className="card compact">
          <div className="card-title"><h2>Проверки</h2><span className="pill">Без изменений</span></div>
          <div className="safe-actions">
            <button type="button" className="button" disabled={loading} onClick={result.refresh}>Обновить</button>
            <a className="button" href="/preflight/group/main-blocked-routes" target="_blank" rel="noopener">Проверить группу main</a>
            <a className="button" href="/status/full" target="_blank" rel="noopener">Полный статус</a>
          </div>
        </section>
        <section className="card">
          <div className="card-title"><h2>Состояние системы</h2>
            <span className={`pill ${!ready ? "warn" : ready.ready ? "ok" : "bad"}`}>
              {!ready ? "нет данных" : ready.ready ? "штатно" : "требует внимания"}
            </span>
          </div>
          {typeof ready?.status_ok === "boolean" && !ready.unconfigured && <p>Последняя операция: {ready.status_ok ? "успешно" : "ошибка"}.
            {ready.source_settings_restored && " Настройки источника восстановлены."}</p>}
          <div className="kv-grid">
            {Object.entries(details).map(([name, value]) => <div className="kv" key={name}><span>{name}</span><strong>{value}</strong></div>)}
          </div>
        </section>
        <Jobs jobs={jobs} />
        <section className="card">
          <div className="card-title"><h2>Файлы данных</h2><span className="pill">Только чтение</span></div>
          <div className="list">
            {files.length ? files.map(file => <Row key={file.path || file.name} title={file.name || file.path}
              note={file.exists ? [formatBytes(file.size), file.mtime].filter(Boolean).join(" · ") : file.path}
              state={file.exists ? "есть" : "нет"} tone={file.exists ? "ok" : "bad"} />)
              : <Row title="Файлы не получены" note="/api/diagnostics" state="нет данных" tone="warn" />}
          </div>
        </section>
      </div>
      <div className="raw-grid">
        <RawData title="Готовность · /ready" data={ready} />
        <RawData title="Диагностика · /api/diagnostics" data={rawDiagnostics} />
      </div>
    </section>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Diagnostics />);
