import { expect, test, type BrowserContext } from "playwright/test";

test("warns about stale routes but not intentionally disabled updates", async ({ page, context }) => {
  let freshness = "stale";
  const time = "2026-10-03T12:00:00Z";

  await context.route("**/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/backend", "");
    if (path === "/auth/session") return route.fulfill({ json: {
      csrf_token: "test", expires_at: "2099-01-01T00:00:00Z",
    } });
    if (path === "/ready") return route.fulfill({ json: {
      ready: true, app: "The333-BGP", gobgp_ready: true,
      rib_count: 2, advertised_count: 2, last_good_count: 2,
      status_ok: true, errors: [], time,
    } });
    if (path === "/api/diagnostics") return route.fulfill({ json: {
      ok: true, app: "The333-BGP", time, gobgp_ready: true,
      gobgp_rib_count: 2, sources_count: 1,
      source_declines: freshness === "stale" ? ["test-feed"] : [],
      route_freshness: {
        status: freshness, snapshot_updated_at: "2026-10-03T09:00:00Z",
        age_seconds: 10800, threshold_seconds: 5400,
      },
      last_status: { ok: true, time, prefix_summary: { count: 2 } },
    } });
    if (path === "/api/sources") return route.fulfill({ json: {
      ok: true, sources: [{ name: "manual", type: "static", enabled: true }], time,
    } });
    if (path === "/api/update-history") return route.fulfill({ json: { ok: true, history: [], count: 0, file: "", time } });
    if (path === "/api/services") return route.fulfill({ json: { ok: true, catalog: [], state: { services: {} }, time } });
    if (path === "/api/server-resources") return route.fulfill({ json: {
      ok: true, cpu: { used_percent: 2, cores: 2 },
      ram: { total_bytes: 1024, available_bytes: 512, used_bytes: 512, used_percent: 50 },
      disk: { path: "/", total_bytes: 2048, used_bytes: 1024, free_bytes: 1024, used_percent: 50 }, time,
    } });
    if (path === "/api/runtime-settings") return route.fulfill({ json: {
      ok: true, version: 1, route_auto_update: {
        enabled: true, interval_minutes: 30, interval_seconds: 1800,
        minimum_minutes: 5, maximum_minutes: 10080,
      }, automatic_backup: { enabled: false, interval_days: 1, retention: 20, mode: "on_change" }, time,
    } });
    if (path === "/api/jobs") return route.fulfill({ json: { ok: true, jobs: [], time } });
    return route.fulfill({ status: 503, body: "Unavailable in fixture" });
  });

  await page.goto("/");
  const systemStatus = page.locator(".ops-status-card");
  await expect(systemStatus).toContainText("Свежесть маршрутов");
  await expect(systemStatus).toContainText("нет успешного применения 3 часа");
  await expect(systemStatus).toContainText("Потери покрытия IPv4");

  freshness = "disabled";
  await page.reload();
  await expect(systemStatus).not.toContainText("Свежесть маршрутов");
  await expect(systemStatus).not.toContainText("Потери покрытия IPv4");
});

test("compact polling, schedule, feed dates and correlated apply history", async ({ page, context }, testInfo) => {
  const requests: (string | undefined)[] = [];
  await degradedFixture(context, { readinessStatus: 503, diagnosticsStatus: 200 });
  await context.route("**/backend/api/diagnostics", async route => {
    requests.push(route.request().headers()["x-the333-diagnostics"]);
    await route.fallback();
  });
  const time = "2026-12-01T10:00:00Z";
  await context.route("**/backend/api/runtime-settings", route => route.fulfill({ json: {
    ok: true, route_auto_update: { enabled: true, interval_minutes: 60, interval_seconds: 3600,
      schedule_state: "scheduled", next_run_at: time }, automatic_backup: {}, time
  } }));
  await context.route("**/backend/api/sources", route => route.fulfill({ json: {
    ok: true, sources: [{ name: "test-feed", type: "url", enabled: true, url: "https://example.com/list" }],
    trends: { "test-feed": { at: time, previous_at: "2026-12-01T04:00:00Z", accepted: 500, coverage: 20000,
      accepted_delta: 0, coverage_delta: -256, removed: 256, uncovered: 128, streak: 2, cached: false } },
    freshness: { "test-feed": { fetched_at: time, unchanged_since: time, last_modified: time } }, time
  } }));
  await context.route("**/backend/api/update-history", route => route.fulfill({ json: {
    recovery: [
      { time: "2026-12-01T04:02:30Z", code: "ready", actions: ["backup_start", "verified"] },
      { time: "2026-12-01T04:00:00Z", code: "address", actions: [] },
    ],
    ok: true, count: 1, history: [{ ok: true, time, trigger: "manual", final_count: 2,
      operation_id: "abcdef001234", settings_changed: ["sources", "modules"],
      added: 1, deleted: 0, unchanged: 1, duration_seconds: 4, selected_sources: ["test-feed"] }]
  } }));
  await page.goto("/");
  const nav = (name: string) => page.locator("button.nav-item").filter({ hasText: name }).click();
  await nav("Источники маршрутов");
  await expect(page.locator(".source-card")).toContainText("Без изменений с");
  await expect(page.locator(".source-card")).toContainText("По данным источника");
  await expect(page.locator(".source-observation")).toBeInViewport();
  await page.getByText("Без покрытия: 128 IPv4").click();
  await expect(page.locator(".source-card")).toContainText("Выбыло из источника: 256 IPv4");
  await expect(page.locator(".dashboard:has(.source-observation)")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: testInfo.outputPath("observed-source.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.locator(".source-observation").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBeTruthy();
  expect(await page.locator(".route-comparison").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.locator(".source-card").screenshot({ path: testInfo.outputPath("source-changes-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await nav("История");
  const recovery = page.locator(".history-project-event").filter({ hasText: "Проверка запуска" });
  await expect(recovery.first()).toContainText("Проверена прежняя версия");
  await expect(recovery.last()).toContainText("Ожидание IP-адреса");
  const reason = recovery.first().locator(".service-job-meta > span:not(.pill)");
  const readable = () => reason.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);
  expect(await readable()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await readable()).toBeTruthy();
  await recovery.first().screenshot({ path: testInfo.outputPath("recovery-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".history-entry").first()).toContainText("Изменения настроек: источники, модули");
  await expect(page.locator(".history-entry").first()).toContainText("#abcdef00");
  await expect(page.locator(".dashboard:has(.history-entry)")).toHaveCSS("opacity", "1");
  await expect(page.locator(".history-entry").first()).toContainText("2 маршрута");
  expect(await page.locator(".history-change-chip").first().evaluate(el => el.clientHeight)).toBeLessThan(42);
  await page.screenshot({ path: testInfo.outputPath("apply-history.png") });
  await nav("Маршруты");
  await expect(page.getByText(/Следующий сбор:/).first()).toBeVisible();
  expect(requests[0]).toBe("compact");
  await nav("Подключения");
  await expect.poll(() => requests.at(-1)).toBeUndefined();
  await context.route("**/backend/api/diagnostics", route => route.abort());
  await nav("Дашборд");
  await expect(page.getByRole("alert")).toContainText("диагностика (последний ответ:");
});

async function degradedFixture(context: BrowserContext, state: {
  readinessStatus: number; diagnosticsStatus: number; invalidReady?: boolean; sourcesStatus?: number; historyStatus?: number;
}) {
  const time = "2026-11-18T12:00:00Z";
  await context.route("**/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/backend", "");
    if (path === "/auth/session") return route.fulfill({ json: { csrf_token: "test", expires_at: "2099-01-01T00:00:00Z" } });
    if (path === "/ready") return state.invalidReady
      ? route.fulfill({ status: state.readinessStatus, body: "<html>Service unavailable</html>" })
      : route.fulfill({ status: state.readinessStatus, json: {
        ready: false, app: "The333-BGP", gobgp_ready: true, status_ok: false,
        rib_count: 42, advertised_count: 42, last_good_count: 42,
        errors: ["last status is not ok"], time,
      } });
    if (path === "/api/diagnostics") return route.fulfill({ status: state.diagnosticsStatus, json: {
      ok: true, app: "The333-BGP", gobgp_ready: true, gobgp_rib_count: 42, sources_count: 1,
      last_status: { ok: false, time, error: "Сбор маршрутов не выполнен." }, time,
    } });
    if (path === "/api/sources") return route.fulfill({ status: state.sourcesStatus ?? 200, json: {
      ok: true, sources: [{ name: "manual", type: "static", enabled: true, manual_entries: ["example.com"] }], time,
    } });
    if (path === "/api/update-history") return route.fulfill({ status: state.historyStatus ?? 200, json: { ok: true, count: 1, history: [{
      ok: false, trigger: "auto_failed", mode: "auto_update_failed", time,
      error: "Сбор маршрутов не выполнен.", final_count: 42,
    }], time } });
    if (path === "/api/services") return route.fulfill({ json: { ok: true, catalog: [], state: { services: {} }, time } });
    if (path === "/api/server-resources") return route.fulfill({ json: {
      ok: true, cpu: { used_percent: 2, cores: 2 },
      ram: { total_bytes: 1024, used_bytes: 512, available_bytes: 512, used_percent: 50 },
      disk: { path: "/", total_bytes: 4000000000, used_bytes: 2000000000, free_bytes: 2000000000, used_percent: 50, pressure: "normal" }, time,
    } });
    if (path === "/api/runtime-settings") return route.fulfill({ json: {
      ok: true, route_auto_update: { enabled: true, interval_minutes: 360, interval_seconds: 21600 },
      automatic_backup: { enabled: false, interval_days: 1, retention: 20, mode: "on_change" }, time,
    } });
    if (path === "/api/jobs") return route.fulfill({ json: { ok: true, jobs: [], time } });
    return route.fulfill({ status: 503, body: "Unavailable in fixture" });
  });
}

test("source preview distinguishes blocked, cached and fresh lists", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 200, diagnosticsStatus: 200 });
  await context.route("**/backend/api/sources", (route) => route.fulfill({ json: {
    ok: true, sources: [{ name: "feed", type: "url", enabled: false, url: "https://source.example/list" }],
  } }));
  let state = "failed";
  await context.route("**/backend/api/sources/preview/feed", (route) => route.fulfill({ json: {
    ok: state !== "failed", source: { name: "feed", enabled: false },
    stat: { stale: state === "cached" },
    summary: { final_count: 936 }, coverage: { exact: 641, covered: 295, partial: 0, outside: 0 },
    safety: { ok: state !== "failed", warnings: state === "fresh" ? [] : [state === "cached" ? "Возраст: 12 мин." : "Сбой DNS"] },
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Источники маршрутов", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "Предпросмотр feed" });
  for (const [mode, label] of [["failed", "сбор не завершён"], ["cached", "из кэша"], ["fresh", "источник выключен"]]) {
    state = mode;
    await page.locator(".source-preview-button").click();
    await expect(modal.locator(".pill")).toHaveText(label);
    await expect(modal.getByRole("button", { name: "Рассчитать включение" })).toBeEnabled({ enabled: mode !== "failed" });
    if (mode !== "fresh") await expect(modal).toContainText(mode === "failed" ? "Сбой DNS" : "Возраст: 12 мин.");
    if (mode === "fresh") {
      await expect(modal).toContainText("уже покрыты");
      await expect(modal).toContainText("295");
      await expect(modal).not.toContainText("+295");
    }
    await modal.locator(".timezone-actions .ghost-button").click();
  }
  const commits: unknown[] = [];
  await context.route("**/backend/api/sources/toggle-preview", route => route.fulfill({ json: {
    ok: true, preview_id: "review", current_advertised: { count: 100 }, final: { count: 101 }, expires_in_seconds: 300,
    change: { requires_approval: true, coverage_added_addresses: 65536, coverage_removed_addresses: 0,
      reasons: ["coverage_added"], candidate_sha256: "f".repeat(64) },
    widest_added: "8.8.0.0/16", diff_vs_current_advertised: {
      add_count: 1, delete_count: 0, add_first_50: ["8.8.0.0/16"], delete_first_50: [],
    },
  } }));
  await context.route("**/backend/api/sources/set-enabled-update", route => {
    commits.push(route.request().postDataJSON());
    return route.fulfill({ json: { update: { apply: { advertised_count: 101, added: 1, deleted: 0 } } } });
  });
  await page.locator(".source-preview-button").click();
  await modal.getByText("Рассчитать включение").click();
  const confirm = page.getByRole("dialog", { name: "Изменение источника" });
  await expect(confirm).toContainText("расширение охвата");
  await expect(confirm).toContainText("8.8.0.0/16");
  expect(commits).toHaveLength(0);
  await confirm.getByText("Подтвердить большое изменение").click();
  await expect(confirm).toBeHidden();
  expect(commits).toEqual([{ name: "feed", enabled: true, preview_id: "review", approve_sha256: "f".repeat(64) }]);
});

test("structured readiness 503 preserves independent status and route failure", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 503, diagnosticsStatus: 200 });
  await page.goto("/");
  const facts = page.getByLabel("Ключевые показатели дашборда");
  await expect(facts).toContainText("Backend: работает");
  await expect(facts).toContainText("BGP: пиры: нет данных");
  await expect(facts).toContainText("RIB: количество совпадает");
  await expect(page.locator(".ops-status-card")).toContainText("Сбор маршрутов не выполнен.");
  await expect(page.locator(".ops-status-card")).not.toContainText("нет данных по sources.json");
  await expect(page.locator(".ops-status-card")).toContainText("свободно");
  await expect(page.locator(".sidebar-runtime-grid")).toContainText("требует внимания");
  await page.getByRole("button", { name: "Подключения", exact: true }).click();
  await expect(page.locator(".compact-summary-grid")).toContainText("пиры: нет данных");
  await expect(page.locator(".compact-summary-grid")).toContainText("42");
});

test("equal counts do not imply matching prefixes; a rejected toggle keeps the API online", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 503, diagnosticsStatus: 200 });
  let matches = false;
  await context.route("**/backend/ready", route => route.fulfill({ status: 503, json: {
    ready: false, gobgp_ready: true, source_settings_restored: true, status_ok: false,
    app: "The333-BGP", rib_count: 42, advertised_count: 42, last_good_count: 42,
    errors: ["last status is not ok"], time: new Date().toISOString(),
    rib_comparison: { matches, attributes_checked: true, missing_count: matches ? 0 : 1,
      extra_count: matches ? 0 : 1, missing: matches ? [] : ["1.1.1.0/24"], extra: matches ? [] : ["8.8.8.0/24"],
      changed_count: 0, unclassified_count: 0, changed: [] },
  } }));
  await page.goto("/");
  const facts = page.getByLabel("Ключевые показатели дашборда");
  await expect(facts).toContainText("RIB: расхождение");
  await expect(facts).toContainText("Backend: работает");
  await expect(page.getByLabel("Результат сбора")).toContainText("Настройки источника восстановлены");
  matches = true;
  await page.reload();
  await expect(facts).toContainText("RIB: состав совпадает");
  await expect(page.getByLabel("Результат сбора")).toContainText("Сбор маршрутов не выполнен");
});

test("dashboard status hints fit their labels and wrap as whole items", async ({ page, context }, testInfo) => {
  await degradedFixture(context, { readinessStatus: 503, diagnosticsStatus: 200 });
  await page.goto("/");
  const facts = page.getByLabel("Ключевые показатели дашборда");
  const attention = facts.getByRole("button", { name: /^Подробности: Внимание: [1-9]/ });
  await expect(attention).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1658, 540, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await facts.screenshot({ path: testInfo.outputPath(`dashboard-facts-${width}.png`) });
    const problems = await facts.evaluate((row) => {
      const bounds = row.getBoundingClientRect();
      const items = Array.from(row.querySelectorAll(".ops-hero-fact"));
      return items.filter((item, index) => {
        const label = item.getBoundingClientRect();
        const hit = (item.closest('[role="button"]') ?? item).getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(item.firstChild!);
        return text.getClientRects().length > 1 || hit.left < bounds.left || hit.right > bounds.right ||
          label.left < hit.left || label.right > hit.right || label.top < hit.top || label.bottom > hit.bottom ||
          items.slice(0, index).some((other) => {
            const prev = other.getBoundingClientRect();
            return prev.right > label.left && prev.bottom > label.top && prev.top < label.bottom;
          });
      }).map((item) => item.textContent);
    });
    expect(problems, `Clipped or overlapping statuses at ${width}px`).toEqual([]);
  }
  await attention.press("Enter");
  await expect(page.getByRole("tooltip")).toContainText("Требует внимания");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toBeHidden();
});

test("one failed endpoint cannot hide successful data or turn unknown RIB green", async ({ page, context }) => {
  const state = { readinessStatus: 503, diagnosticsStatus: 500, invalidReady: false, historyStatus: 200 };
  await degradedFixture(context, state);
  await page.goto("/");
  const facts = page.getByLabel("Ключевые показатели дашборда");
  await expect(facts).toContainText("BGP: пиры: нет данных");
  await expect(page.getByRole("alert")).toContainText("диагностика");
  await expect(page.locator(".ops-status-card")).toContainText("свободно");
  state.invalidReady = true;
  state.historyStatus = 500;
  await page.reload();
  await expect(facts).toContainText("BGP: нет данных");
  await expect(facts).toContainText("RIB: нет данных");
  await expect(facts).not.toContainText("синхронно");
  await expect(facts).not.toContainText("офлайн");
  await expect(page.locator(".ops-update-card .pill")).toHaveText("нет данных");
  await expect(page.locator(".ops-status-card")).toContainText("свободно");
  state.invalidReady = false;
  state.historyStatus = 200;
  state.diagnosticsStatus = 200;
  await page.reload();
  await expect(facts).toContainText("BGP: пиры: нет данных");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a 401 from an independent endpoint still requires login", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 503, diagnosticsStatus: 200, sourcesStatus: 401 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Вход в портал" })).toBeVisible();
});

test("peer sessions are distinct from daemon availability and do not change readiness", async ({ page, context }, testInfo) => {
  await degradedFixture(context, { readinessStatus: 200, diagnosticsStatus: 200 });
  let established = 2;
  let available = true;
  await context.route("**/backend/api/diagnostics", (route) => route.fulfill({ json: {
    ok: true, gobgp_ready: true, gobgp_rib_count: 42,
    bgp_sessions: { available, configured: 2, enabled: 2, established, disabled: 0, unknown: 0, checked_at: new Date().toISOString() },
  } }));
  await page.goto("/");
  const facts = page.getByLabel("Ключевые показатели дашборда");
  await expect(facts).toContainText("BGP: пиры: 2/2");
  const bgp = page.locator(".sidebar-runtime-grid").getByText("пиры: 2/2", { exact: true });
  await expect(bgp).toHaveClass("ok");
  established = 1;
  await page.reload();
  await expect(facts).toContainText("BGP: пиры: 1/2");
  await expect(page.locator(".ops-status-card")).toContainText("Пиры BGP");
  await expect(page.locator(".dashboard")).not.toContainText("undefined");
  await expect(page.locator(".sidebar-runtime-grid").getByText("пиры: 1/2", { exact: true })).toHaveClass("warn");
  await page.screenshot({ path: testInfo.outputPath("bgp-sessions-desktop.png"), fullPage: true });
  available = false;
  await page.reload();
  await expect(facts).toContainText("BGP: пиры: нет данных");
  await expect(page.locator(".ops-status-card")).toContainText("GoBGP доступен");
});

test("the route map selects the failed stage and links to the relevant view", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 503, diagnosticsStatus: 200 });
  await page.goto("/");
  const map = page.getByLabel("Схема публикации маршрутов");
  await expect(map.getByRole("button", { pressed: true })).toContainText("Сбор маршрутов");
  await expect(map).toContainText("Сбор не выполнен");
  await expect(page.locator(".ops-status-heading").first()).toContainText("Требует внимания");
  await map.getByRole("button", { name: /Источники/ }).click();
  await expect(map.getByRole("button", { pressed: true })).toContainText("Источники");
  await map.getByRole("button", { name: "К источникам" }).click();
  await expect(page.locator(".source-card")).toContainText("manual");
  const help = page.getByRole("button", { name: "Справка: Предпросмотр источника manual" });
  await help.press("Enter");
  await expect(page.getByRole("tooltip")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await help.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.locator(".source-card").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.getByRole("button", { name: "Дашборд", exact: true }).click();
  await map.getByRole("button", { name: "К истории" }).click();
  await expect(page.locator(".history-entry").first()).toBeVisible();
});

test("the route map distinguishes confirmed and uncertain pauses even without readiness", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 503, invalidReady: true, diagnosticsStatus: 200 });
  let confirmed = false;
  await context.route("**/backend/api/diagnostics", route => route.fulfill({ json: {
    ok: true, gobgp_ready: true, gobgp_rib_count: 42, last_status: { apply: { advertised_count: 42 } },
    publication: { mode: "paused", confirmed },
    bgp_sessions: { available: true, configured: 1, enabled: 1, established: 1, disabled: 0, unknown: 0 },
  } }));
  await page.goto("/");
  const map = page.getByLabel("Схема публикации маршрутов");
  const facts = page.getByLabel("Ключевые показатели дашборда");
  await expect(facts).toContainText("пауза не подтверждена");
  await expect(facts).not.toContainText("синхронно");
  await expect(map.getByRole("button", { name: /Пиры BGP/ })).toContainText("Не подтверждено");
  await expect(map.locator(".atlas-stop-note")).toHaveCount(0);
  confirmed = true;
  await page.reload();
  await expect(map).toContainText("Публикация приостановлена");
  await expect(facts).toContainText("BGP: пауза");
  await expect(page.locator(".published-stat")).toContainText("Пауза");
  await expect(map.locator(".atlas-link.connected")).toHaveCount(0);
});

test("community commands require a valid enabled profile and the exact connection name", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 200, diagnosticsStatus: 200 });
  const profiles = ["64512:1", "64512:2:1", "64512:3:1"].map((community, i) => ({
    id: "p" + i, title: "Test " + i, community, enabled: i !== 1, sources: [], services: [],
  }));
  await context.route("**/backend/api/communities", route => route.fulfill({ json: {
    ok: true, config: { profiles }, default_community: "64512:100",
  } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Комьюнити", exact: true }).click();
  const panel = page.locator(".community-mikrotik-actions");
  const copy = panel.getByRole("button", { name: "Скопировать команды" });
  const commands = page.locator(".community-mikrotik-code");
  await expect(page.getByText(/Исправьте Large Community/)).toBeVisible();
  await expect(copy).toBeDisabled();
  await panel.locator("select").selectOption("p1");
  await expect(copy).toBeDisabled();
  await panel.locator("select").selectOption("p2");
  await expect(copy).toBeEnabled();
  await panel.locator("input").fill("invalid connection");
  await expect(copy).toBeDisabled();
  await expect(commands).toHaveCount(0);
  await panel.locator("input").fill("profile-A");
  await expect(copy).toBeEnabled();
  await expect(commands).toContainText('name="profile-A"');
  await expect(commands).toContainText("64512:3:1");
});

test("the trend only uses successful collections and remains visible for unchanged counts", async ({ page, context }) => {
  await degradedFixture(context, { readinessStatus: 200, diagnosticsStatus: 200 });
  await context.route("**/backend/api/update-history", route => route.fulfill({ json: {
    ok: true, count: 3, history: [42, 500, 42].map((final_count, i) => ({
      final_count, ok: i !== 1, trigger: "manual", time: new Date(i * 60000).toISOString(),
    })),
  } }));
  await page.goto("/");
  const trend = page.getByRole("img", { name: /Итоги последних сборов: 2.*Минимум: 42, максимум: 42/ });
  await expect(trend).toBeVisible();
  const points = await trend.locator("polyline").evaluate(line =>
    Array.from((line as SVGPolylineElement).points, point => [point.x, point.y]));
  expect(points).toHaveLength(2);
  expect(points[0][0]).toBeLessThan(points[1][0]);
  expect(points[0][1]).toBe(points[1][1]);
});
