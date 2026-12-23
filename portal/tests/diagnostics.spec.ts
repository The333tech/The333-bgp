import { expect, test } from "playwright/test";

test("standalone diagnostics: independent reads, partial failure, recovery and logout", async ({ page }, testInfo) => {
  let phase = "slow";
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const mutations: string[] = [];
  await page.route(/\/(ready|api\/[^/]+)$/, async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") mutations.push(path);
    if (path === "/ready") {
      if (phase === "logout") return route.fulfill({ status: 401 });
      const ready = phase === "healthy";
      return route.fulfill({ status: ready ? 200 : 503, json: {
        ready, gobgp_ready: true, rib_count: 21, advertised_count: 21, errors: ready ? [] : ["Ошибка сбора"],
      } });
    }
    if (path === "/api/jobs") {
      if (phase === "slow") await delayed;
      return phase === "healthy"
        ? route.fulfill({ json: { jobs: [{ id: "1", status: "running", title: "Сбор", progress_percent: 67 }] } })
        : route.fulfill({ status: 503, body: "Offline" });
    }
    if (path === "/api/diagnostics") return route.fulfill({ json: {
      ok: true, safe_env: { LOCAL_AS: 64500, BGP_COMMUNITY: "64500:1" },
      files: [{ path: "sources.json", exists: true, size: 1024 }], ignored: "not-for-export",
    } });
    if (path === "/api/server-resources") return route.fulfill({ json: { disk: { used_percent: 74 } } });
    if (path === "/api/services") return route.fulfill({ json: { catalog: [{}], cache: { enabled_count: 1 } } });
    return route.fallback();
  });
  await page.goto("/diagnostics.html");
  const refresh = page.getByRole("button", { name: "Обновить" });
  await expect(page.locator(".summary")).toContainText("Ошибка сбора");
  await expect(page.locator(".summary")).toContainText("Онлайн");
  await expect(refresh).toBeDisabled();
  release();
  await expect(page.getByRole("status")).toContainText("Доступны не все данные");
  await expect(page.locator(".ops-strip")).toContainText("64500");
  await expect(page.locator(".list").last()).toContainText("sources.json");
  await expect(page.locator("pre").last()).not.toContainText("not-for-export");
  await expect(page.locator("#portalLink")).toHaveAttribute("href", "http://127.0.0.1:8090/");
  phase = "healthy";
  await refresh.click();
  await expect(page.locator(".summary")).toContainText("Работает");
  await expect(page.locator(".list").first()).toContainText("67%");
  await expect(page.getByRole("status")).toContainText("Обновлено в");
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`diagnostics-${width}.png`) });
  }
  phase = "logout";
  await refresh.click();
  await expect(page.getByRole("heading", { name: "Нужна авторизация" })).toBeVisible();
  await expect(page.locator("pre")).toHaveCount(0);
  expect(mutations).toEqual([]);
});

test("both sites use the same local, scalable tab icon", async ({ page }) => {
  await page.route("**/backend/**", route => route.fulfill({ status: 401 }));
  await page.route(/\/(ready|api\/[^/]+)$/, route => route.fulfill({ status: 401 }));
  const icons = new Set<string>();
  for (const path of ["/", "/diagnostics.html"]) {
    await page.goto(path);
    const icon = page.locator('link[rel="icon"]');
    await expect(icon).toHaveAttribute("sizes", "any");
    const uri = await icon.evaluate((node: HTMLLinkElement) => node.href);
    expect(new URL(uri).origin).toBe(new URL(page.url()).origin);
    const response = await page.request.get(uri);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/svg+xml");
    icons.add(await response.text());
  }
  expect(icons.size).toBe(1);
});
