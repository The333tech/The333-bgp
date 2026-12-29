import { expect, test } from "playwright/test";

test("explains longest saved prefix without claiming router state", async ({ page, context }, testInfo) => {
  await context.route("**/backend/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/backend", "");
    if (path === "/auth/session") return route.fulfill({ json: {
      csrf_token: "test", expires_at: "2099-01-01T00:00:00Z",
    } });
    if (path === "/api/routes") return route.fulfill({ json: {
      ok: true, kind: "advertised", label: "Опубликованные", description: "Сохранённый набор",
      query: "", limit: 500, offset: 0, total_count: 0, filtered_count: 0,
      routes: [], first_20: [], last_20: [], available_sets: [],
      file: { name: "advertised_prefixes.txt", path: "", exists: false }, time: new Date().toISOString(),
    } });
    if (path === "/api/routes/lookup") return route.fulfill({ json: {
      ok: true, kind: "ip", query: route.request().postDataJSON().query, normalized: "1.1.1.42",
      snapshot_updated_at: "2026-09-29T00:00:00Z", snapshot_route_count: 3,
      checked_at: "2026-09-29T01:00:00Z", dns_error: null, origin_available: true,
      rib_checked: true, rib_error: null, publication_mode: "publishing",
      addresses: [{ address: "1.1.1.42", probe_allowed: true, match_count: 2,
        origins: [{ kind: "source", id: "list-a", title: "List A" }, { kind: "service", id: "cdn", title: "Shared CDN" }], matches: [
        { prefix: "1.1.1.0/24", communities: ["64500:510:1"], in_gobgp_rib: true },
        { prefix: "1.1.0.0/16", communities: [], in_gobgp_rib: false },
      ] }],
    } });
    if (path === "/api/routes/peers") return route.fulfill({ json: { peers: ["192.0.2.1", "192.0.2.2"] } });
    if (path === "/api/routes/peer") return route.fulfill({ json: {
      in_adj_out: route.request().postDataJSON().peer === "192.0.2.1", checked_at: new Date().toISOString(),
    } });
    if (path === "/api/routes/probe") return route.fulfill({ json: {
      ok: true, address: "1.1.1.42", tcp_443_connected: true,
      elapsed_ms: 87, checked_at: "2026-09-29T01:00:01Z", checked_from: "backend_container",
    } });
    return route.fulfill({ status: 503, body: "Unavailable in fixture" });
  });

  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Маршруты" }).click();
  const panel = page.getByRole("region", { name: "Проверка адреса по маршрутам" });
  await panel.getByRole("textbox", { name: "IP-адрес или домен" }).fill("1.1.1.42");
  await panel.getByRole("button", { name: "Проверить" }).click();
  await expect(panel.locator(".route-lookup-match code")).toHaveText(["1.1.1.0/24", "1.1.0.0/16"]);
  await expect(panel).toContainText("GoBGP RIB: префикс найден");
  await expect(panel).toContainText("GoBGP RIB: префикс отсутствует");
  await expect(panel).toContainText("свежий AWG handshake");
  await expect(panel).toContainText("Источники адреса: источник «List A», модуль «Shared CDN»");
  await expect(panel).not.toContainText("источник префикса в снимке не сохранён");
  await expect(panel).toContainText("не подтверждает приём роутером");
  await expect(panel).not.toContainText("TCP/443 из Backend доступен");
  await panel.getByRole("button", { name: "Проверить TCP/443" }).click();
  await expect(panel).toContainText("TCP/443 из Backend доступен (87 мс)");
  await expect(panel).toContainText("Успех не доказывает приём маршрута MikroTik или выход LAN-клиента через VPN");
  await panel.getByText("Выбрать пир").click();
  await panel.getByText("Проверить отправку").click();
  await expect(panel).toContainText("есть в исходящей таблице для 192.0.2.1");
  await panel.getByLabel("Пир GoBGP").selectOption("192.0.2.2");
  await expect(panel).not.toContainText("таблице для 192.0.2.1");
  await panel.getByText("Проверить отправку").click();
  await expect(panel).toContainText("отсутствует в исходящей таблице для 192.0.2.2");
  await page.screenshot({ path: testInfo.outputPath("route-lookup-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath("route-lookup-mobile.png"), fullPage: true });
});

test("distinguishes client DNS, exclusions and IPv6 without probing", async ({ page, context }) => {
  const calls: string[] = [];
  await context.route("**/backend/**", route => {
    const path = new URL(route.request().url()).pathname.replace("/backend", "");
    if (path === "/auth/session") return route.fulfill({ json: { csrf_token: "test", expires_at: "2099-01-01T00:00:00Z" } });
    if (path.startsWith("/api/routes/") && !path.includes("exclusions")) calls.push(path);
    if (path === "/api/routes/lookup") {
      expect(route.request().postDataJSON()).toEqual({ query: "api.example.org", client_ips: ["1.1.1.1", "2001:db8::1"] });
      return route.fulfill({ json: {
        kind: "domain", normalized: "api.example.org", client_ipv6: ["2001:db8::1"],
        addresses: [{ address: "1.1.1.1", from_client: true, server_answer: false, last_seen: new Date().toISOString(),
          in_grace: true, match_count: 0, matches: [], exclusion: "1.1.1.1/32" }],
      } });
    }
    return route.fulfill({ status: 503, body: "Unavailable" });
  });
  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Маршруты" }).click();
  const panel = page.getByRole("region", { name: "Проверка адреса по маршрутам" });
  await panel.getByLabel("IP-адрес или домен").fill("api.example.org");
  await panel.getByLabel("IP клиента для домена").fill("1.1.1.1, 2001:db8::1");
  await panel.getByRole("button", { name: "Проверить", exact: true }).click();
  for (const text of ["нет в текущем ответе", "Действует исключение", "только IPv4", "временно сохранён"]) {
    await expect(panel).toContainText(text);
  }
  await panel.getByLabel("IP клиента для домена").clear();
  await expect(panel).not.toContainText("Действует исключение");
  expect(calls.filter(path => /lookup|probe|peer/.test(path))).toEqual(["/api/routes/lookup"]);
});

test("can inspect the router table without falsely offering BGP export or a TCP probe", async ({ page, context }) => {
  await context.route("**/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/backend", "");
    if (path === "/auth/session") return route.fulfill({ json: {
      csrf_token: "test", expires_at: "2099-01-01T00:00:00Z",
    } });
    if (path === "/api/routes/lookup") return route.fulfill({ json: {
      ok: true, kind: "ip", query: "8.8.8.8", normalized: "8.8.8.8",
      snapshot_updated_at: "2026-09-29T00:00:00Z", snapshot_route_count: 3,
      checked_at: "2026-09-29T01:00:00Z", dns_error: null, dns_truncated: false,
      rib_checked: false, rib_error: null, publication_mode: "publishing", origin_available: false,
      addresses: [{ address: "8.8.8.8", probe_allowed: true, match_count: 0, matches: [] }],
    } });
    return route.fulfill({ status: 503, body: "Unavailable in fixture" });
  });

  await page.goto("/");
  await page.locator(".nav-item").filter({ hasText: "Маршруты" }).click();
  const panel = page.getByRole("region", { name: "Проверка адреса по маршрутам" });
  await panel.getByRole("textbox", { name: "IP-адрес или домен" }).fill("8.8.8.8");
  await panel.getByRole("button", { name: "Проверить", exact: true }).click();
  await expect(panel).toContainText("В последнем успешном наборе нет маршрута");
  await expect(panel).toContainText("Нет данных для сравнения двух публикаций");
  await expect(panel.getByRole("button", { name: "Проверить TCP/443" })).toHaveCount(0);
  await expect(panel).not.toContainText("Дальше на MikroTik");
  await expect(panel.getByRole("button", { name: "Выбрать пир" })).toHaveCount(0);
  const wizard = panel.locator(".path-diagnostics");
  await wizard.locator("summary").click();
  await wizard.getByRole("button", { name: "2. MikroTik" }).click();
  await expect(wizard).toContainText("8.8.8.8 in dst-address");
  await wizard.getByRole("textbox", { name: "Вывод BGP и маршрута" }).fill(
    "THE333_ROUTES 8.8.8.8 main\n0 As dst-address=0.0.0.0/0 routing-table=main gateway=192.0.2.1\nTHE333_END");
  await expect(wizard).toContainText("В снимке BGP нет покрытия");
});
