import { test, expect } from "@playwright/test";

test("keeps the chosen category when switching an advanced ranking source", async ({ page }) => {
  const profiles = ["黄茶", "茶礼品"].map((category, index) => ({
    id: `source-${index}`, entity_type: "shop", category_label: category,
    params: { cateId: String(index + 10), rankType: "gmv", dateType: "month", dateRange: "2025-12-01|2025-12-31" },
    captured_at: "2026-01-01T00:00:00Z", source_page: "https://sycm.taobao.com/mc/free/market_rank", sample_count: 10,
  }));
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = {};
    if (path === "/api/session") data = { token: "test" };
    if (path === "/api/tasks") data = { tasks: [] };
    if (path === "/api/periods") data = { periods: [] };
    if (path === "/api/connection") data = {
      ok: true, status: "ready", profiles, account_id: "account",
      categories: [{ id: "1", name: "茶", label: "茶" }],
    };
    await route.fulfill({ json: data });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "店铺榜", exact: true }).click();
  const source = page.getByRole("combobox", { name: "榜单来源" });
  await expect(source).toHaveCount(0);
  await page.getByRole("combobox", { name: "类目", exact: true }).selectOption("1");
  await page.getByRole("button", { name: "高级筛选", exact: true }).click();
  await source.selectOption("source-1");
  await expect(page.getByRole("combobox", { name: "类目", exact: true })).toHaveValue("1");
  await expect(page.getByText("本次采集类目", { exact: true }).locator("..")).toHaveText("本次采集类目茶");
});

test("resumes directly from history with the saved task scope", async ({ page }) => {
  const id = "b".repeat(32);
  let task = {
    id, status: "failed", can_resume: true, pages: 20, count: 200, total: 300,
    profile: { entity_type: "item", account_label: "原店铺", category_label: "茶",
      params: { dateType: "month", dateRange: "2026-01-01|2026-01-31" } },
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    message: "已保留断点", missing: [],
  };
  let resumeCalls = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = {};
    if (path === "/api/session") data = { token: "test" };
    if (path === "/api/connection") data = { ok: false, status: "idle", profiles: [] };
    if (path === "/api/tasks") data = { tasks: [task] };
    if (path.endsWith("/items")) data = { items: [], total: 200 };
    if (path === `/api/tasks/${id}/resume`) {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postData()).toBeNull();
      resumeCalls++;
      task = { ...task, status: "queued", can_resume: false, message: "等待从第 21 页继续" };
      data = task;
    }
    await route.fulfill({ json: data });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "采集记录" }).click();
  await page.getByRole("button", { name: "查看断点" }).click();
  const status = page.locator(`[data-task-id="${id}"]`);
  await expect(status).toBeFocused();
  await expect(status).toContainText("原店铺 · 茶 · 月 2026-01-01 至 2026-01-31");
  await page.getByRole("button", { name: "采集记录" }).click();
  await page.getByRole("button", { name: "从第 21 页继续" }).click();
  await expect(status).toBeFocused();
  await expect(status).toContainText("等待从第 21 页继续");
  expect(resumeCalls).toBe(1);
});
