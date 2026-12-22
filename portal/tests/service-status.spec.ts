import { expect, test, type BrowserContext } from "playwright/test";

const fetchedAt = "2026-10-01T10:00:00Z";
const calculatedAt = "2026-10-16T10:00:00Z";
const provider = (extra: Record<string, unknown> = {}) => ({
  name: "service-source", type: "geosite_plain", accepted: 5, ignored: 0,
  warnings_count: 0, parsed_domain_count: 150, selected_domain_count: 150,
  source: { source_url: "https://example.com/list", provenance: { fetched_at: calculatedAt, stale: false } },
  ...extra,
});

const cases = [
  { id: "unverified", title: "Модуль без результата", stat: { skipped: true, accepted: 0, providers: [] } },
  { id: "partial", title: "Неполный список", stat: { accepted: 5, providers: [provider({ truncated: true, selected_domain_count: 100 })] } },
  { id: "cached", title: "Резервный кэш", stat: { accepted: 5, providers: [provider({ source: { source_url: "https://example.com/list", provenance: { fetched_at: fetchedAt, stale: true, cache_hit: true } } })] } },
  { id: "dns-warning", title: "Маленький профиль с DNS", stat: { accepted: 5, providers: [provider({
    warnings_count: 1, warnings: ["example.com: DNS unavailable"],
    domain_stats: [{ domain: "example.com", warning: "DNS unavailable", last_success_at: calculatedAt }],
  })] } },
  { id: "healthy", title: "Проверенный модуль", stat: { accepted: 5, providers: [provider()] } },
  { id: "google", title: "Google", stat: { accepted: 5, providers: [provider()] } },
  { id: "failed", title: "Ошибка источника", stat: { accepted: 0, error: "Unavailable", providers: [provider({ accepted: 0, error: "Unavailable" })] } },
  { id: "dns-empty", title: "DNS без сохранённых адресов", stat: { accepted: 0, providers: [provider({
    accepted: 0, warnings_count: 1,
    domain_stats: [{ domain: "example.com", warning: "DNS unavailable", resolve_status: "temporary_failure", cache_hit: false, last_success_at: null }],
  })] } },
];

async function installFixture(context: BrowserContext, options: { unavailable?: boolean } = {}) {
  const mutations: string[] = [];
  let previewFails = false;
  const services = {
    ok: true, time: calculatedAt,
    catalog: cases.map(({ id, title }) => ({ id, title, category: "ai", description: "Маршруты выбранного сервиса.", providers: [{ type: "geosite_plain", name: "configured-provider", max_domains: 150 }] })),
    state: { services: Object.fromEntries(cases.map(({ id }) => [id, { enabled: true }])) },
    cache: { time: calculatedAt, enabled_count: cases.length, services_count: cases.length, final_count: 25,
      service_stats: cases.map(({ id, title, stat }) => ({ id, title, enabled: true, ...stat })) },
    source_refresh: { sources: {} },
  };
  await context.route("**/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/backend", "");
    if (route.request().method() !== "GET") mutations.push(path);
    if (path === "/auth/session") return route.fulfill({ json: { csrf_token: "test", expires_at: "2099-01-01T00:00:00Z" } });
    if (path === "/ready") return route.fulfill({ json: { ready: true, app: "The333-BGP", gobgp_ready: true, rib_count: 1, advertised_count: 1, last_good_count: 1, status_ok: true, errors: [], time: calculatedAt } });
    if (path === "/api/diagnostics") return route.fulfill({ json: { ok: true, gobgp_ready: true, gobgp_rib_count: 1, time: calculatedAt } });
    if (path === "/api/server-resources") return route.fulfill({ json: {
      ok: true, cpu: { used_percent: 2, cores: 2 },
      ram: { total_bytes: 1024, available_bytes: 512, used_bytes: 512, used_percent: 50 },
      disk: { path: "/", total_bytes: 2048, used_bytes: 1024, free_bytes: 1024, used_percent: 50 }, time: calculatedAt,
    } });
    if (path === "/api/runtime-settings") return route.fulfill({ json: {
      ok: true, version: 1, route_auto_update: { enabled: false, interval_minutes: 30, interval_seconds: 1800 },
      automatic_backup: { enabled: false, interval_days: 1, retention: 20, mode: "on_change" }, time: calculatedAt,
    } });
    if (path === "/api/routes/publication") return route.fulfill({ json: { mode: "publishing", peer_admin_state: "up", confirmed: false } });
    if (path === "/api/sources") return route.fulfill({ json: { ok: true, sources: [], time: calculatedAt } });
    if (path === "/api/update-history") return route.fulfill({ json: { ok: true, history: [], count: 0, time: calculatedAt } });
    if (path === "/api/services") return options.unavailable
      ? route.fulfill({ status: 503, json: { detail: "Fixture unavailable" } })
      : route.fulfill({ json: services });
    if (path === "/api/services/candidates") return route.fulfill({ json: { ok: true, candidates: [], sources: [], auto: false, time: calculatedAt } });
    if (path === "/api/jobs") return route.fulfill({ json: { ok: true, jobs: [], time: calculatedAt } });
    if (path === "/api/product/update/status") return route.fulfill({ json: { operation: null, ready: true, blocked: false, current_version: "0.92b" } });
    if (path === "/api/services/resolve/healthy") return previewFails
      ? route.fulfill({ status: 503, json: { detail: "Preview unavailable" } })
      : route.fulfill({ json: {
        ok: true, id: "healthy", time: calculatedAt, enabled: true, would_apply: false,
        final_count: 3, first_50: ["8.8.8.0/24"], errors: [],
        providers: [provider({ name: "preview-only-source", accepted: 3, selected_domain_count: 20, truncated: true })],
      } });
    return route.fulfill({ status: 503, body: "Unavailable in fixture" });
  });
  return { mutations, services, failPreview: () => { previewFails = true; } };
}

test("unknown status blocks submission; recovery separates active jobs from past results", async ({ page, context }) => {
  const { mutations } = await installFixture(context);
  const running = { id: "external", kind: "route_update", title: "Текущий сбор", stage: "Сбор модулей", status: "running" };
  const history = Array.from({ length: 5 }, (_, i) => ({
    id: String(i), kind: "service_source_refresh", title: "Архив " + i, status: "succeeded", finished_at: calculatedAt,
  }));
  let state = "offline";
  await context.route("**/backend/api/jobs?*", route => state === "offline"
    ? route.fulfill({ status: 503 })
    : route.fulfill({ json: { ok: true, jobs: [
      { id: "backup", kind: "system_backup", title: "Бэкап сервера", status: "running" },
      ...history,
      ...(state === "missing" ? [] : [{ ...running, status: state, error: state === "failed" ? "Сбой источника" : null,
        finished_at: state === "failed" ? "2026-10-19T10:00:00Z" : null }])
    ] } }));
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const panel = page.locator(".service-jobs-panel");
  const apply = panel.getByRole("button", { name: /^Применить маршруты модулей/ });
  await expect(panel).toContainText("Не удалось проверить задачи");
  await expect(apply).toBeDisabled();
  await expect(panel.locator(".task-idle")).toHaveCount(0);
  state = "running";
  await panel.getByRole("button", { name: "Проверить сейчас" }).click();
  await expect(panel.getByRole("progressbar", { name: "Текущий сбор" })).toBeVisible();
  await expect(panel).not.toContainText("Бэкап сервера");
  await expect(panel.getByText("Архив 0")).toBeHidden();
  await panel.locator("summary").click();
  await expect(panel.getByText("Архив 0")).toBeVisible();
  await expect(panel.getByRole("progressbar")).toHaveCount(1);
  state = "missing";
  await panel.getByRole("button", { name: "Обновить статус задач" }).click();
  await expect(panel).toContainText("Сервер не подтвердил статус задачи");
  await expect(apply).toBeDisabled();
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  state = "failed";
  await panel.getByRole("button", { name: "Проверить сейчас" }).click();
  await expect(panel.locator(".task-last")).toContainText("Сбой источника");
  await expect(apply).toBeEnabled();
  expect(mutations).toEqual([]);
});

test("preview is an estimate; dismissing apply does not publish and a module change clears the diff", async ({ page, context }) => {
  const { services, mutations } = await installFixture(context);
  const diff = { add_count: 2, delete_count: 1, add_first_50: ["192.0.2.1/32", "192.0.2.2/32"], delete_first_50: ["198.51.100.0/24"] };
  await context.route("**/backend/api/services/apply-preview", route => route.fulfill({ json: {
    ok: true, preview_id: "a".repeat(32), expires_in_seconds: 300, current_advertised: { count: 25 }, final: { count: 26 }, diff_vs_current_advertised: diff,
  } }));
  await context.route("**/backend/api/services/set-enabled", route => {
    const { id, enabled } = route.request().postDataJSON();
    services.state.services[id].enabled = enabled;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const panel = page.locator(".service-jobs-panel");
  await expect(panel.locator(".task-idle")).toBeVisible();
  await expect(panel.locator(".task-delta")).toHaveCount(0);
  await panel.getByRole("button", { name: /^Предпросмотр маршрутов модулей/ }).click();
  await expect(panel).toContainText("не применено");
  await expect(panel.locator(".task-delta")).toContainText("+2");
  await expect(panel.locator(".task-delta")).toContainText("−1");
  await panel.getByText(/Состав расчёта/).click();
  await expect(panel.getByText("198.51.100.0/24")).toBeVisible();
  let confirmation = "";
  page.once("dialog", dialog => { confirmation = dialog.message(); return dialog.dismiss(); });
  await panel.getByRole("button", { name: /^Применить маршруты модулей/ }).click();
  expect(confirmation).toContain("добавить 2, удалить 1");
  expect(mutations).toEqual([]);
  page.once("dialog", dialog => dialog.accept());
  const card = page.locator(".service-catalog-panel article").filter({ hasText: "Проверенный модуль" });
  await card.getByRole("button", { name: "Выключить", exact: true }).click();
  await expect(card.getByRole("button", { name: "Включить", exact: true })).toBeVisible();
  await expect(panel.locator(".task-preview")).toHaveCount(0);
  expect(mutations).toEqual([]);
});

test("queue cancellation needs server permission and a terminal reply; stale polls cannot undo it", async ({ page, context }) => {
  await installFixture(context);
  const queued = { id: "sync", kind: "service_candidates_refresh", title: "Поиск", status: "queued", cancellable: true };
  let stale = false;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await context.route("**/backend/api/jobs?*", async route => {
    if (stale) await delayed;
    await route.fulfill({ json: { ok: true, jobs: [queued] } });
  });
  await context.route("**/backend/api/jobs/sync/cancel", route =>
    route.fulfill({ json: { ok: true, job: { ...queued, status: "cancelled", cancellable: false } } }));
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const panel = page.locator(".service-jobs-panel");
  const cancel = panel.getByRole("button", { name: "Отменить до запуска" });
  await expect(cancel).toBeVisible();
  stale = true;
  const request = page.waitForRequest("**/backend/api/jobs?limit=30");
  await panel.getByRole("button", { name: "Обновить статус задач" }).click();
  await request;
  await cancel.click();
  await expect(panel.locator(".task-last")).toContainText("Отменено");
  const response = page.waitForResponse("**/backend/api/jobs?limit=30");
  release();
  await response;
  await expect(cancel).toHaveCount(0);
  await expect(panel.locator(".task-last")).toContainText("Отменено");
});

test("disabled publication and incomplete previews cannot be applied; catalog search survives switching views", async ({ page, context }) => {
  const { mutations } = await installFixture(context);
  let complete = false;
  await context.route("**/backend/api/services/apply-preview", route => route.fulfill({ json: complete ? {
    ok: true, preview_id: "a".repeat(32), expires_in_seconds: 300, service_routes_enabled: false, current_advertised: { count: 1 }, final: { count: 1 },
    diff_vs_current_advertised: { add_count: 0, delete_count: 0 },
  } : { ok: true } }));
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const panel = page.locator(".service-jobs-panel");
  const preview = panel.getByRole("button", { name: /^Предпросмотр маршрутов модулей/ });
  const apply = panel.getByRole("button", { name: /^Применить маршруты модулей/ });
  await preview.click();
  await expect(panel).toContainText("неполный расчёт");
  await expect(apply).toBeDisabled();
  complete = true;
  await preview.click();
  await expect(panel).toContainText("Без изменений");
  await expect(panel).toContainText("публикация отключена");
  await expect(apply).toBeDisabled();
  const input = page.getByPlaceholder("Поиск по каталогу");
  await input.fill("Google");
  const views = page.getByRole("group", { name: "Списки сервисов" });
  await views.getByText("Найденные сервисы").click();
  await expect(input).toBeHidden();
  await expect(page.locator(".service-candidates-panel")).toContainText("ещё не выполнялся");
  await views.getByText("Каталог модулей").click();
  await expect(input).toHaveValue("Google");
  await page.locator(".module-strip").getByRole("button", { name: /Диагностика/ }).click();
  await expect(input).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Сортировка" })).toHaveValue("issues");
  expect(mutations).toEqual([]);
});

test("a completed worker cannot turn a failed source refresh green", async ({ page, context }) => {
  const { mutations } = await installFixture(context);
  const failed = {
    id: "provider", kind: "service_source_refresh", title: "Обновление Geosite", status: "succeeded", stage: "Готово",
    result_summary: { ok: false, providers_checked: 3, errors_count: 1 }, finished_at: calculatedAt,
  };
  await context.route("**/backend/api/jobs?*", route => route.fulfill({ json: { ok: true, jobs: [failed] } }));
  await page.goto("/");
  await expect(page.locator(".ops-events-card .service-job-row.bad")).toContainText("ошибка");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const result = page.locator(".task-last .task-result");
  await expect(result).toContainText("Ошибок: 1");
  await expect(result).toContainText("Не все источники обновились");
  await expect(result).not.toContainText("Готово");
  await page.locator(".nav-item").filter({ hasText: "История" }).click();
  await expect(page.locator(".history-project-event.bad")).toContainText("ошибка");
  await expect(page.locator(".history-project-event")).not.toContainText("Готово");
  expect(mutations).toEqual([]);
});

test("scheduled collection is separate from the queue and invalidates a previous estimate", async ({ page, context }) => {
  const { mutations } = await installFixture(context);
  let schedule = "scheduled";
  await context.route("**/backend/api/runtime-settings", route => route.fulfill({ json: {
    ok: true, route_auto_update: { enabled: true, interval_minutes: 30, interval_seconds: 1800, schedule_state: schedule },
    automatic_backup: { enabled: false, interval_days: 1, retention: 20, mode: "on_change" },
  } }));
  await context.route("**/backend/api/services/apply-preview", route => route.fulfill({ json: {
    ok: true, preview_id: "a".repeat(32), expires_in_seconds: 300, current_advertised: { count: 10 }, final: { count: 12 },
    diff_vs_current_advertised: { add_count: 2, delete_count: 0 },
  } }));
  await page.clock.install();
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const panel = page.locator(".service-jobs-panel");
  await panel.getByRole("button", { name: /^Предпросмотр маршрутов модулей/ }).click();
  await expect(panel.locator(".task-preview")).toBeVisible();
  schedule = "running";
  await page.clock.fastForward(31_000);
  await expect(panel).toContainText("Идёт сбор маршрутов по расписанию");
  await expect(panel.locator(".task-preview")).toHaveCount(0);
  const apply = panel.getByRole("button", { name: /^Применить маршруты модулей/ });
  await expect(apply).toBeDisabled();
  schedule = "scheduled";
  await panel.getByRole("button", { name: "Обновить статус задач" }).click();
  await expect(apply).toBeEnabled();
  await expect(panel.locator(".task-preview")).toHaveCount(0);
  expect(mutations).toEqual([]);
});

test("confirmed calculation sends only its id, not a second collection", async ({ page, context }) => {
  await installFixture(context);
  const sent: unknown[] = [];
  await context.route("**/backend/api/services/apply-preview", route => route.fulfill({ json: {
    ok: true, preview_id: "b".repeat(32), expires_in_seconds: 300,
    current_advertised: { count: 10 }, final: { count: 16 },
    dns: { fresh: 22, retained: 4, fallback_domains: 0, grace_seconds: 86400 },
    diff_vs_current_advertised: { add_count: 6, delete_count: 0 }
  } }));
  await context.route("**/backend/api/update/job", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: {detail: "Повторите предпросмотр"} });
  });
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const panel = page.locator(".service-jobs-panel");
  await panel.getByRole("button", { name: /^Предпросмотр маршрутов модулей/ }).click();
  await expect(panel).toContainText("временно сохранено: 4");
  page.once("dialog", dialog => dialog.accept());
  await panel.getByRole("button", { name: /^Применить маршруты модулей/ }).click();
  await expect.poll(() => sent).toEqual([{preview_id: "b".repeat(32)}]);
});

test("route preview shows activity without inventing progress and stops on failure", async ({ page, context }, testInfo) => {
  await installFixture(context);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  await context.route("**/backend/api/services/apply-preview", async (route) => {
    await pending;
    await route.fulfill({ status: 503, json: { detail: "Расчёт недоступен" } });
  });
  await page.clock.install();
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  await page.getByRole("button", { name: /^Предпросмотр маршрутов модулей/ }).click();
  const bar = page.getByRole("progressbar", { name: "Предпросмотр маршрутов модулей" });
  await expect(bar).toBeVisible();
  expect(await bar.getAttribute("aria-valuenow")).toBeNull();
  await expect(bar.locator("span")).toHaveCSS("animation-name", "route-task-progress-slide");
  await page.clock.fastForward(31_000);
  await expect(page.getByText(/Ожидаем результат расчёта/)).toBeVisible();
  await page.locator(".service-jobs-panel").screenshot({ path: testInfo.outputPath("route-preview-progress-desktop.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(bar).toBeVisible();
  const panel = page.locator(".service-jobs-panel");
  const apply = page.getByRole("button", { name: /^Применить маршруты модулей/ });
  const panelBounds = (await panel.boundingBox())!;
  const applyBounds = (await apply.boundingBox())!;
  expect(applyBounds.x + applyBounds.width).toBeLessThanOrEqual(panelBounds.x + panelBounds.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator(".service-jobs-panel").screenshot({ path: testInfo.outputPath("route-preview-progress-mobile.png"), animations: "disabled" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(bar.locator("span")).toHaveCSS("animation-name", "none");
  finish();
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".service-job-row.bad")).toContainText("Не удалось получить предпросмотр");
});

test("route application shows server stages, connection loss and completion", async ({ page, context }) => {
  await installFixture(context);
  let connectionLost = false;
  let showJob = false;
  let status = "running";
  let stage = "Сбор маршрутов модулей";
  const origin = new Date().toISOString();
  const currentJob = () => ({
    id: "apply-job", key: "route_update:manual", kind: "route_update", title: "Применение маршрутов",
    started_at: origin, status, stage,
  });
  await context.route("**/backend/api/jobs?*", (route) => connectionLost
    ? route.fulfill({ status: 503 })
    : route.fulfill({ json: { ok: true, jobs: showJob ? [currentJob()] : [] } }));
  await context.route("**/backend/api/update/job", (route) => {
    showJob = true;
    return route.fulfill({ json: { ok: true, job: currentJob() } });
  });
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /^Применить маршруты модулей/ }).click();
  const bar = page.getByRole("progressbar", { name: "Применение маршрутов" });
  const row = page.locator(".service-jobs-panel .service-job-row");
  await expect(bar).toBeVisible();
  await expect(row).toContainText(stage);
  connectionLost = true;
  await expect(row).toContainText("Нет связи с сервером");
  connectionLost = false;
  stage = "Применение и проверка маршрутов в GoBGP";
  await expect(row).toContainText(stage);
  await expect(row).not.toContainText("Нет связи с сервером");
  status = "succeeded";
  stage = "Готово";
  await expect(bar).toHaveCount(0);
  await expect(row).toContainText("Готово");
});

test("module scope and data status remain independent on dashboard and catalog", async ({ page, context }, testInfo) => {
  const fixture = await installFixture(context);
  await page.goto("/");
  const active = page.locator(".ops-active-modules-card");
  await expect(active.locator(".ops-module-row").filter({ hasText: "Модуль без результата" })).toContainText("не проверен");
  await expect(active.locator(".ops-module-row").filter({ hasText: "Неполный список" })).toContainText("частично");
  await expect(page.locator(".ops-status-card")).toContainText("проверить данные: 6");

  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const card = (id: string) => page.locator(".service-catalog-panel .service-compact-card").filter({ has: page.locator(".table-sub", { hasText: new RegExp(`^${id}$`) }) });
  await expect(card("unverified").locator(".service-data-status")).toHaveText("не проверен");
  await expect(card("unverified").locator(".service-data-status")).not.toHaveClass(/\bok\b/);
  await expect(card("unverified")).not.toContainText("0 маршрутов");
  await expect(card("partial").locator(".service-data-status")).toHaveText("частично");
  await expect(card("cached").locator(".service-data-status")).toHaveText("кэш");
  await expect(card("failed").locator(".service-data-status")).toHaveText("ошибка");
  await expect(card("healthy").locator(".service-data-status")).toHaveText("проверен");
  await expect(card("dns-empty").locator(".service-data-status")).toHaveText("нет маршрутов");
  await expect(card("dns-warning").locator(".quality-profile-pill")).toHaveText("компактный");
  await expect(card("google").locator(".quality-profile-pill")).toHaveText("инфраструктурный");
  await expect(card("google").locator(".service-data-status")).toHaveText("проверен");
  await expect(card("dns-warning").getByLabel("Предупреждения модуля dns-warning")).toContainText("1");
  await expect(page.locator(".service-catalog-panel")).not.toContainText("точный");
  await page.locator(".service-catalog-panel").screenshot({ path: testInfo.outputPath("service-status-desktop.png") });

  await card("partial").getByRole("button", { name: "Параметры", exact: true }).click();
  const partial = page.getByRole("dialog", { name: "Параметры Неполный список" });
  await expect(partial).toContainText("Доменов: 100 из 150");
  await partial.getByRole("button", { name: "Закрыть параметры модуля" }).click();
  await card("cached").getByRole("button", { name: "Параметры", exact: true }).click();
  const cached = page.getByRole("dialog", { name: "Параметры Резервный кэш" });
  await expect(cached.locator(".service-provider-data")).toContainText("01-10-2026");
  await expect(cached.locator(".service-details-data-status")).toContainText("16-10-2026");
  await cached.screenshot({ path: testInfo.outputPath("service-source-age-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  const actions = await cached.locator(".service-details-actions").boundingBox();
  const providers = await cached.locator(".service-details-provider-list").boundingBox();
  expect(actions).not.toBeNull();
  expect(providers).not.toBeNull();
  expect(providers!.y).toBeGreaterThanOrEqual(actions!.y + actions!.height);
  await cached.locator(".service-provider-data").scrollIntoViewIfNeeded();
  await cached.screenshot({ path: testInfo.outputPath("service-source-age-mobile.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(fixture.mutations).toEqual([]);
});

test("preview shows its own providers and failure cannot masquerade as success", async ({ page, context }, testInfo) => {
  const fixture = await installFixture(context);
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  const healthy = page.locator(".service-catalog-panel .service-compact-card").filter({ hasText: "Проверенный модуль" });
  await healthy.getByRole("button", { name: "Предпросмотр", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "Параметры Проверенный модуль" });
  await expect(modal).toContainText("preview-only-source");
  await expect(modal).not.toContainText("configured-provider");
  await expect(modal).toContainText("Доменов: 20 из 150");
  await expect(modal.locator(".service-details-data-status")).toContainText("частично");
  await expect(modal).toContainText("Предпросмотр, не применён");
  await expect(healthy.locator(".service-data-status")).toHaveText("проверен");
  fixture.failPreview();
  await modal.getByRole("button", { name: "Предпросмотр", exact: true }).click();
  await expect(modal.getByRole("alert")).toContainText("Проверка не завершена");
  await expect(modal.getByRole("alert")).toContainText("предыдущий результат");
  await modal.screenshot({ path: testInfo.outputPath("service-preview-failure.png") });
  expect(fixture.mutations).toEqual(["/api/services/resolve/healthy", "/api/services/resolve/healthy"]);
});

test("missing services API is explicitly unknown and does not invent healthy modules", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await installFixture(context, { unavailable: true });
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Модули сервисов" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось получить данные модулей" })).toContainText("Состояние модулей неизвестно");
  await expect(page.locator(".service-catalog-panel .service-data-status.ok")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("catalog and discovery remember separate page sizes and reset scrolling", async ({ page, context }, testInfo) => {
  const { services, mutations } = await installFixture(context);
  const categories = ["adult", "ai", "cdn", "cloud", "dev", "finance", "gaming", "media",
    "messenger", "other", "platform", "productivity", "service", "social", "video"];
  const items = Array.from({ length: 1567 }, (_, index) => ({
    ...services.catalog[0], id: `item-${index}`, title: `Сервис №${index}`,
    category: categories[index % categories.length], importable: true, providers_count: 1,
  }));
  services.catalog = items.slice(0, 201);
  await context.route("**/backend/api/services/candidates", route => route.fulfill({
    json: { ok: true, candidates: items, sources: [], auto: false, time: calculatedAt },
  }));
  await page.setViewportSize({ width: 1658, height: 980 });
  await page.goto("/");
  const nav = page.locator(".nav-item").filter({ hasText: "Модули сервисов" });
  await nav.click();
  const views = page.getByRole("group", { name: "Списки сервисов" });
  const control = page.getByRole("group", { name: "Постраничный просмотр" });
  const size = control.getByRole("combobox", { name: "Карточек на странице" });
  const cards = page.locator(".service-compact-card");
  const next = control.getByLabel("Следующая страница");
  await expect(cards).toHaveCount(50);
  await expect(control).toContainText("1-50 из 201");
  await expect(size.locator("option")).toHaveText(["25", "50", "100", "200"]);
  await size.selectOption("200");
  await expect(cards).toHaveCount(200);
  await next.click();
  await expect(cards).toHaveCount(1);
  await expect(next).toBeDisabled();
  await size.selectOption("25");
  await expect(control).toContainText("1-25 из 201");
  await views.getByText("Найденные сервисы").click();
  await expect(cards).toHaveCount(50);
  await expect(control).toContainText("1-50 из 1567");
  await expect(control).toContainText("1/32");
  const scroller = page.locator(".service-candidate-scroll");
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await next.click();
  await expect(control).toContainText("51-100 из 1567");
  await expect(scroller).toHaveJSProperty("scrollTop", 0);
  await size.selectOption("200");
  await expect(cards).toHaveCount(200);
  await size.selectOption("100");
  await expect(cards).toHaveCount(100);
  await next.click();
  await page.getByPlaceholder("Поиск по найденным").fill("item-1566");
  await expect(cards).toHaveCount(1);
  await expect(control).toContainText("1-1 из 1");
  await page.getByPlaceholder("Поиск по найденным").fill("xyz-no-match");
  await expect(cards).toHaveCount(0);
  await expect(control).toContainText("0-0 из 0");
  await expect(next).toBeDisabled();
  await page.reload();
  await nav.click();
  await expect(size).toHaveValue("25");
  await views.getByText("Найденные сервисы").click();
  await expect(size).toHaveValue("100");
  const toolbar = page.locator(".service-category-toolbar");
  for (const width of [1658, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await toolbar.screenshot({ path: testInfo.outputPath(`page-size-${width}.png`) });
    expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await control.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  expect(mutations).toEqual([]);
});
