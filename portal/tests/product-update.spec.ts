import { test, expect, BrowserContext, Page } from "playwright/test";

const pauseFailure = {
  code: "bgp_pause_unconfirmed", message: "Не удалось подтвердить остановку всех BGP-пиров.",
  steps: [
    "Закрой окно обновления.",
    "Нажми «Повторить остановку BGP» и подтверди действие.",
    "Дождись статуса «BGP: публикация остановлена».",
    "Повторно запусти обновление.",
    "После успешного обновления возобнови публикацию BGP, если она необходима.",
  ],
  note: "После обновления BGP останется на паузе до ручного возобновления.",
  action: "Проверь паузу BGP.",
};

async function fixture(context: BrowserContext) {
  const session = { csrf_token: "test", expires_at: "2099-01-01T00:00:00Z" };
  const server = { operation: null as any, posts: 0, offline: false, expired: false, ready: false, reject: false,
    omitLatest: false, latestBeta: "0.85b", updateChecks: 0, manifestOffline: false, manifestInvalid: false,
    impactOffline: false, core: "4.9.0-r5", impact: { service: "ready", standard_path: true,
      core_version: "4.9.0-r5", compose_created: "5.1.4", compose_installed: "5.1.4" } };
  await context.route("**/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/backend", "");
    if (path === "/auth/session") return route.fulfill({ json: session });
    if (path === "/auth/login") { server.expired = false; return route.fulfill({ json: session }); }
    if (path === "/api/product/update/status") {
      if (server.offline) return route.fulfill({ status: 503, body: "Restarting" });
      if (server.expired) return route.fulfill({ status: 401, body: "Session expired" });
      return route.fulfill({ json: { operation: server.operation, ready: server.ready,
        current_version: server.ready ? "0.85b" : "0.84.1b",
        blocked: ["running", "queued", "recovery_required"].includes(server.operation?.status) } });
    }
    if (path === "/api/product/update/impact") {
      return route.fulfill(server.impactOffline ? { status: 503 } : { json: server.impact });
    }
    if (path === "/api/product/updates") {
      server.updateChecks += 1;
      if (server.manifestOffline) return route.fulfill({ status: 503, body: "Unavailable" });
      return route.fulfill({ json: {
      ok: !server.manifestInvalid, current_version: "0.84.1b", current_channel: "beta", update_enabled: true,
      manifest_url: "https://example.com/manifest.json",
      latest: server.omitLatest ? undefined : { stable: "0.84", beta: server.latestBeta },
      versions: [
        ...(server.latestBeta === "0.85b" ? [] : [{ version: server.latestBeta, channel: "beta", title: `v${server.latestBeta}` }]),
        { version: "0.85b", channel: "beta", title: "v0.85b", core_version: server.core, changelog: ["Обновление"], status: "доступна" },
        { version: "0.84.1b", channel: "beta", title: "v0.84.1b", status: "доступна" },
        { version: "0.84", channel: "stable", title: "v0.84", status: "доступна" },
        { version: "0.83", channel: "stable", title: "v0.83", status: "доступна" },
      ],
    } });
    }
    if (path === "/api/product/update/job") {
      server.posts += 1;
      if (server.reject) return route.fulfill({ status: 409, json: { detail: "Недостаточно места для безопасного обновления." } });
      const body = route.request().postDataJSON();
      server.operation = { request_id: body.request_id, version: "0.85b", previous_version: "0.84.1b",
        status: "running", stage: "backup", started_at: new Date().toISOString(), history: [] };
      return route.fulfill({ json: { ok: true, job: { id: body.request_id } } });
    }
    // Deliberately failing dashboard readiness must not break update polling.
    return route.fulfill({ status: 503, body: "Not ready" });
  });
  return server;
}

async function start(page: Page) {
  await page.goto("/");
  await page.getByTitle("Открыть страницу обновлений портала").click();
  await page.getByRole("button", { name: "Обновить выбранную версию" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("rechecks Compose before the POST and requires a separate confirmation", async ({ page, context }, testInfo) => {
  const server = await fixture(context);
  await page.goto("/");
  await page.getByTitle("Открыть страницу обновлений портала").click();
  const startButton = page.getByRole("button", { name: "Обновить выбранную версию" });
  await expect(startButton).toBeEnabled();
  await expect(page.getByText(/Docker Compose изменился/)).toHaveCount(0);
  server.impact.compose_installed = "5.8.1";
  await startButton.click();
  const warning = page.getByRole("dialog", { name: "Возможен перерыв BGP" });
  await expect(warning).toContainText("с 5.1.4 на 5.8.1");
  await page.screenshot({path: testInfo.outputPath("compose-warning.png")});
  await warning.getByRole("button", { name: "Отмена" }).click();
  await expect(warning).not.toBeVisible();
  expect(server.posts).toBe(0);
  await startButton.click();
  await warning.getByRole("button", { name: "Продолжить обновление" }).click();
  await expect.poll(() => server.posts).toBe(1);
});

test("service repair is offered only for a stock unit and can be rechecked", async ({ page, context }, testInfo) => {
  const server = await fixture(context);
  server.impact.service = "refresh";
  server.core = "4.9.0-r6";
  await page.goto("/");
  await page.getByTitle("Открыть страницу обновлений портала").click();
  const command = page.getByText("bash /opt/the333-bgp/scripts/the333bgp.sh install-updater-service");
  await expect(command).toBeVisible();
  await expect(page.getByText(/Меняется GoBGP Core/)).toBeVisible();
  await expect(page.locator(".updates-page")).toHaveCSS("opacity", "1");
  await page.screenshot({path: testInfo.outputPath("unit-drift.png"),fullPage:true});
  server.impact.service = "custom";
  const retry = page.getByRole("button", { name: "Проверить службу" });
  await retry.click();
  await expect(page.getByText(/Настройки отличаются от штатных/)).toBeVisible();
  await expect(command).toHaveCount(0);
  server.impact.service = "ready";
  await retry.click();
  await expect(page.getByRole("button", { name: "Проверить обновления" })).toBeEnabled();
  await expect(retry).toHaveCount(0);
  expect(server.posts).toBe(0);
});

test("unavailable impact check cannot silently start an update on mobile", async ({ page, context }, testInfo) => {
  const server = await fixture(context);
  server.impactOffline = true;
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto("/");
  await page.locator(".mobile-update-button").click();
  await page.getByRole("button", { name: "Обновить выбранную версию" }).click();
  const warning = page.getByRole("dialog", { name: "Возможен перерыв BGP" });
  await expect(warning).toContainText("исключить нельзя");
  expect(await warning.evaluate(d => d.scrollWidth <= d.clientWidth + 1)).toBeTruthy();
  await page.screenshot({path: testInfo.outputPath("unknown-mobile.png")});
  await page.keyboard.press("Escape");
  await expect(warning).not.toBeVisible();
  expect(server.posts).toBe(0);
});

test("storage report requires confirmation, expires on conflict and never submits paths", async ({ page, context }, testInfo) => {
  const server = await fixture(context);
  let reports = 0;
  const requests: unknown[] = [];
  await context.route("**/backend/api/product/storage", route => {
    reports++;
    return route.fulfill({ json: {
      sizes: { project: 2000, data: 4000, updates: 123000, zip: 15400 }, free_bytes: 420000000,
      keep: 2, protected: { "backup-new.tar.gz": "pending", "backup-old.tar.gz": "rolled_back" },
      unmanaged_archives: { count: 1, logical_bytes: 5000 }, archive_bytes: 512,
      plan_id: reports === 1 ? "f".repeat(64) : null, blocked: reports > 1, skipped: 0,
      archives: ["before-update.tar.gz"], images: ["ghcr.io/the333tech/the333-bgp-portal@sha256:" + "a".repeat(64)],
    } });
  });
  await context.route("**/backend/api/product/storage/cleanup", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { detail: "Список изменился." } });
  });
  await page.goto("/");
  await page.getByTitle("Открыть страницу обновлений портала").click();
  await expect(page.getByText("Проверить место")).toBeVisible();
  expect(reports).toBe(0);
  await page.getByText("Проверить место").click();
  await page.getByText("Под защитой", { exact: false }).click();
  await expect(page.getByText(/Результат операции не подтверждён/)).toBeVisible();
  await page.getByText("Посмотреть список").click();
  const dialog = page.getByRole("dialog", { name: "Очистка хранилища" });
  await expect(dialog).toContainText("before-update.tar.gz");
  await expect(dialog).not.toContainText("backup-new.tar.gz");
  await dialog.getByText("Отмена").click();
  expect(requests).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath("storage.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText("Посмотреть список").click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await dialog.getByText("Удалить по списку").click();
  await expect(page.getByRole("alert").filter({ hasText: "Список изменился" })).toBeVisible();
  expect(requests).toEqual([{ plan_id: "f".repeat(64) }]);
  await page.getByText("Проверить место").click();
  await expect(page.getByText(/Очистка заблокирована/)).toBeVisible();
  await expect(page.getByText("Посмотреть список")).toHaveCount(0);
  expect(server.posts).toBe(0);
});

test("update picker shows only the latest release of each channel", async ({ page, context }) => {
  await fixture(context);
  await page.goto("/");
  await page.getByTitle("Открыть страницу обновлений портала").click();
  const choices = page.locator(".updates-version-list .updates-version-row");
  await expect(choices).toHaveCount(2);
  await expect(choices).toContainText(["v0.84", "v0.85b"]);
  await expect(page.getByRole("radio", { name: /v0\.85b/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "Обновить выбранную версию" })).toBeEnabled();
});

test("update picker falls back to newest versions when latest metadata is missing", async ({ page, context }) => {
  const server = await fixture(context);
  server.omitLatest = true;
  await page.goto("/");
  await page.getByTitle("Открыть страницу обновлений портала").click();
  const choices = page.locator(".updates-version-list .updates-version-row");
  await expect(choices).toHaveCount(2);
  await expect(choices).toContainText(["v0.84", "v0.85b"]);
  await expect(page.getByRole("radio", { name: /v0\.85b/ })).toBeChecked();
});

test("manual check and ordinary reload refresh the footer even when dashboard APIs fail", async ({ page, context }) => {
  const server = await fixture(context);
  await page.goto("/");
  const footer = page.locator(".sidebar-update-button");
  await expect(footer).toContainText("+NEW v0.85b");
  expect(server.updateChecks).toBe(1);
  await footer.click();
  server.latestBeta = "0.86b";
  await page.getByRole("button", { name: "Проверить обновления", exact: true }).click();
  await expect(page.getByRole("radio", { name: /v0\.86b/ })).toBeChecked();
  await expect(footer).toContainText("+NEW v0.86b");
  expect(server.updateChecks).toBe(2);
  server.latestBeta = "0.87b";
  await page.reload();
  await expect(footer).toContainText("+NEW v0.87b");
  expect(server.updateChecks).toBe(3);
});

test("footer and open update picker refresh periodically without a page reload", async ({ page, context }) => {
  const server = await fixture(context);
  await page.clock.install();
  await page.goto("/");
  const footer = page.locator(".sidebar-update-button");
  await expect(footer).toContainText("+NEW v0.85b");
  await footer.click();
  server.latestBeta = "0.86b";
  await page.clock.fastForward(5 * 60_000);
  await expect(footer).toContainText("+NEW v0.86b");
  await expect(page.getByRole("radio", { name: /v0\.86b/ })).toBeChecked();
  expect(server.updateChecks).toBe(2);
});

test("returning to the portal checks once and throttles repeated focus events", async ({ page, context }) => {
  const server = await fixture(context);
  await page.clock.install();
  await page.goto("/");
  const footer = page.locator(".sidebar-update-button");
  await expect(footer).toContainText("+NEW v0.85b");
  server.latestBeta = "0.86b";
  await page.clock.fastForward(61_000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(footer).toContainText("+NEW v0.86b");
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
  });
  expect(server.updateChecks).toBe(2);
});

test("failed release check is not shown as current and recovers automatically", async ({ page, context }) => {
  const server = await fixture(context);
  await page.clock.install();
  await page.goto("/");
  const footer = page.locator(".sidebar-update-button");
  await expect(footer).toContainText("+NEW v0.85b");
  await footer.click();
  server.manifestOffline = true;
  await page.getByRole("button", { name: "Проверить обновления", exact: true }).click();
  await expect(footer).toContainText("проверка недоступна");
  await expect(page.getByRole("button", { name: "Обновить выбранную версию" })).toBeDisabled();
  await expect(page.locator(".updates-page .action-status-box")).toContainText("Повторная попытка выполняется автоматически");
  server.manifestOffline = false;
  server.latestBeta = "0.86b";
  await page.clock.fastForward(61_000);
  await expect(footer).toContainText("+NEW v0.86b");
  await expect(page.getByRole("button", { name: "Обновить выбранную версию" })).toBeEnabled();
});

test("a successful HTTP response with a failed manifest never claims the footer is current", async ({ page, context }) => {
  const server = await fixture(context);
  await page.goto("/");
  const footer = page.locator(".sidebar-update-button");
  await expect(footer).toContainText("+NEW v0.85b");
  await footer.click();
  server.manifestInvalid = true;
  await page.getByRole("button", { name: "Проверить обновления", exact: true }).click();
  await expect(footer).toContainText("проверка недоступна");
  await expect(page.getByRole("button", { name: "Обновить выбранную версию" })).toBeDisabled();
});

test("update owns progress, survives reconnect and reloads exactly once", async ({ page, context }, testInfo) => {
  const server = await fixture(context);
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Создание резервной копии");
  expect(await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.querySelector("dialog")?.contains(document.activeElement))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("update-desktop.png"), fullPage: true });
  server.offline = true;
  await expect(page.getByRole("dialog")).toContainText("Связь с сервером временно недоступна", { timeout: 16000 });
  server.offline = false;
  server.expired = true;
  await expect(page.getByLabel("Пароль портала")).toBeVisible({ timeout: 22000 });
  await page.getByLabel("Пароль портала").fill("test-password");
  await page.getByRole("button", { name: "Продолжить наблюдение" }).click();
  await expect(page.getByLabel("Пароль портала")).not.toBeVisible();
  let reloads = 0;
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) reloads += 1; });
  await page.evaluate(() => {
    window.addEventListener("beforeunload", (event) => {
      sessionStorage.setItem("the333.test.update-reload-warned", String(event.defaultPrevented));
    }, { once: true });
  });
  server.operation = { ...server.operation, status: "succeeded", stage: "readiness" };
  await expect(page.getByRole("dialog")).toContainText("Ожидаем готовности новой версии");
  expect(reloads).toBe(0);
  server.ready = true;
  await expect.poll(() => reloads).toBe(1);
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("the333.test.update-reload-warned"))).toBe("false");
  expect(server.posts).toBe(1);
});

test("a second tab follows the same operation, then shows rollback", async ({ page, context }) => {
  const server = await fixture(context);
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Создание резервной копии");
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.getByRole("dialog")).toContainText("Создание резервной копии");
  server.operation = { ...server.operation, status: "rolled_back", stage: "rolled_back" };
  await expect(other.getByRole("dialog")).toContainText("Предыдущая версия восстановлена");
  await expect(other.getByRole("button", { name: "Закрыть", exact: true })).toBeEnabled();
  expect(server.posts).toBe(1);
});

test("pause preflight provides five ordered steps and a manual resume notice", async ({ page, context }, testInfo) => {
  await fixture(context);
  await page.route("**/backend/api/product/update/job", (route) =>
    route.fulfill({ status: 409, json: { detail: pauseFailure.action, failure: pauseFailure } }));
  await start(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert").getByRole("listitem")).toHaveText(pauseFailure.steps);
  await expect(dialog.getByRole("alert")).toContainText(pauseFailure.note);
  await dialog.screenshot({ path: testInfo.outputPath("pause-guidance.png") });
  await page.setViewportSize({ width: 360, height: 640 });
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(dialog).toHaveCount(0);
});

test("rollback shows the BGP pause instructions without retrying the update", async ({ page, context }) => {
  const server = await fixture(context);
  await start(page);
  await expect.poll(() => server.posts).toBe(1);
  server.operation = { ...server.operation, status: "rolled_back", stage: "rolled_back",
    failure: pauseFailure };
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Предыдущая версия восстановлена", { timeout: 10000 });
  await expect(dialog.getByRole("alert")).toContainText("Повторить остановку BGP");
  await expect(dialog.getByRole("alert").getByRole("listitem")).toHaveText(pauseFailure.steps);
  await expect(dialog.getByRole("alert")).toContainText(pauseFailure.note);
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(dialog).toHaveCount(0);
  expect(server.posts).toBe(1);
});

test("preflight rejection remains readable instead of disappearing at the next poll", async ({ page, context }) => {
  const server = await fixture(context);
  server.reject = true;
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Недостаточно места");
  await expect(page.getByRole("dialog")).toHaveClass(/product-update-dialog--error/);
  await expect(page.getByRole("button", { name: "Закрыть", exact: true })).toBeEnabled();
  expect(server.posts).toBe(1);
});

test("failed update is red, explains disk space and stops its timer", async ({ page, context }, testInfo) => {
  const server = await fixture(context);
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Создание резервной копии");
  server.operation = { ...server.operation, status: "failed", stage: "download",
    finished_at: new Date().toISOString(), duration_seconds: 10.694,
    failure: { code: "disk_space", message: "Недостаточно места: свободно 1624 МБ, требуется не менее 2048 МБ.",
      action: "Освободи ещё не менее 424 МБ на этом диске, сохранив рабочие данные и резервные копии. Затем повтори обновление." } };
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveClass(/product-update-dialog--error/);
  await expect(dialog.getByRole("alert")).toContainText("1624 МБ");
  await expect(dialog.getByRole("alert")).toContainText("424 МБ");
  await expect(dialog.getByRole("heading", { name: "Обновление не выполнено." })).toHaveCSS("color", "rgb(255, 170, 165)");
  await expect(dialog.locator(".product-update-spinner")).toHaveCount(0);
  await expect(dialog.locator(".product-update-elapsed")).toHaveText("Остановлено через: 0 мин 10 с");
  await page.clock.install();
  await page.clock.fastForward(15000);
  await expect(dialog.locator(".product-update-elapsed")).toHaveText("Остановлено через: 0 мин 10 с");
  await expect(dialog.getByRole("button", { name: "Закрыть", exact: true })).toBeEnabled();
  expect(server.posts).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("update-failed-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("update-failed-mobile.png") });
});

test("unknown failure keeps diagnostics and uses the old server finish timestamp", async ({ page, context }) => {
  const server = await fixture(context);
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Создание резервной копии");
  server.operation = { ...server.operation, status: "failed", stage: "download",
    started_at: "2026-10-20T01:37:53Z", updated_at: "2026-10-20T01:38:03Z" };
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Причина ошибки не распознана");
  await expect(dialog.locator(".product-update-elapsed")).toHaveText("Остановлено через: 0 мин 10 с");
  await dialog.getByText("Подробности", { exact: true }).click();
  await expect(dialog).toContainText(`data/host-updater-results/${server.operation.request_id}.json`);
  await page.clock.install();
  await page.clock.fastForward(15000);
  await expect(dialog.locator(".product-update-elapsed")).toHaveText("Остановлено через: 0 мин 10 с");
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(server.posts).toBe(1);
});

test("recovery is red and has no running spinner or timer while writes remain locked", async ({ page, context }) => {
  const server = await fixture(context);
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Создание резервной копии");
  server.operation = { ...server.operation, status: "recovery_required", stage: "readiness", duration_seconds: 90,
    failure: { code: "update_timeout", message: "Превышено допустимое время обновления.",
      action: "Не запускай обновление повторно. Проверь VM и журнал операции." } };
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveClass(/product-update-dialog--error/);
  await expect(dialog.getByRole("alert")).toContainText("Не запускай обновление повторно");
  await expect(dialog.locator(".product-update-spinner")).toHaveCount(0);
  await expect(dialog.locator(".product-update-elapsed")).toHaveText("Остановлено через: 1 мин 30 с");
  await expect(dialog.getByRole("button", { name: "Закрыть", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.clock.install();
  await page.clock.fastForward(15000);
  await expect(dialog.locator(".product-update-elapsed")).toHaveText("Остановлено через: 1 мин 30 с");
  expect(server.posts).toBe(1);
});

test("a legacy job failure without an end timestamp freezes the displayed elapsed time", async ({ page, context }) => {
  const server = await fixture(context);
  await start(page);
  await expect(page.getByRole("dialog")).toContainText("Создание резервной копии");
  server.operation = { ...server.operation, stage: "preflight", started_at: new Date(Date.now() - 10000).toISOString() };
  const elapsed = page.getByRole("dialog").locator(".product-update-elapsed");
  await expect(elapsed).toHaveText(/Прошло: 0 мин 1[0-9] с/);
  server.operation = { ...server.operation, status: "failed" };
  await expect(elapsed).toHaveText(/Остановлено через: 0 мин 1[0-9] с/);
  const frozen = await elapsed.innerText();
  await page.clock.install();
  await page.clock.fastForward(15000);
  await expect(elapsed).toHaveText(frozen);
  expect(server.posts).toBe(1);
});

test("unregistered request can be closed without a second update", async ({ page, context }) => {
  const server = await fixture(context);
  await page.goto("/");
  await page.evaluate(() => {
    sessionStorage.setItem("the333.product-update.pending", "a".repeat(32));
    sessionStorage.setItem("the333.product-update.pending-at", String(Date.now() - 130000));
  });
  await page.reload();
  await expect(page.getByRole("dialog")).toContainText("Сервер не зарегистрировал запрос");
  await expect(page.getByRole("button", { name: "Закрыть", exact: true })).toBeEnabled();
  expect(server.posts).toBe(0);
});

test("update dialog fits a narrow viewport without horizontal overflow", async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(context);
  await page.goto("/");
  await page.locator(".mobile-update-button").click();
  await page.getByRole("button", { name: "Обновить выбранную версию" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const bounds = await page.getByRole("dialog").boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: testInfo.outputPath("update-mobile.png") });
});
