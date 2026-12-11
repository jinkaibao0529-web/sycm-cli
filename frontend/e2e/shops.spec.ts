import { test, expect } from '@playwright/test';

test('shop rankings select dates and categories, preserve task scope, preview links and export history', async ({ page }) => {
  const item = { id: 'item', entity_type: 'item', path: '/mc/mq/mkt/item/offline/rank.json', params: { cateId: '1', dateType: 'recent7', dateRange: '2026-12-04|2026-12-10' }, captured_at: '2026-12-11T00:00:00Z' };
  const shop = { ...item, id: 'shop', entity_type: 'shop', path: '/mc/mq/mkt/shop/offline/rank.json' };
  let task: any = { id: 'c'.repeat(32), status: 'completed', profile: { ...shop }, created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:01:00Z', count: 1, pages: 1, total: 1, missing: [], message: '完成' };
  let posted: any;
  let exported = '';
  let availableCategories = [{ id: '1', name: '类目甲', label: '类目甲' }, { id: '2', name: '类目乙', label: '类目乙' }];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let value: any = {};
    if (path === '/api/session') value = { token: 'test' };
    else if (path === '/api/setup') value = { extension_path: 'C:\\test' };
    else if (path === '/api/connection') value = { ok: true, status: 'ready', message: '已识别', profiles: [item, shop], categories: availableCategories };
    else if (path === '/api/periods') value = { periods: ['realtime', 'recent7', 'recent30', 'day', 'week', 'month'].map(mode => ({ mode, label: mode, available: true, min_anchor: null, max_anchor: mode === 'month' ? '2026-11-01' : '2026-12-10', anchor_date: mode === 'month' ? '2026-11-01' : '2026-12-10' })) };
    else if (path === '/api/tasks' && route.request().method() === 'POST') {
      posted = route.request().postDataJSON();
      task = { ...task, status: 'running', profile: { ...shop, params: { ...shop.params, cateId: posted.category_id, dateRange: `${posted.anchor_date}|${posted.anchor_date}` }, period: { mode: 'day', label: '日', start_date: posted.anchor_date, end_date: posted.anchor_date } } };
      value = task;
    } else if (path === '/api/tasks') value = { tasks: [task] };
    else if (path.endsWith('/items')) value = { items: [{ rank: '1', shop_id: '123', seller_id: '999', shop_name: '测试店铺', shop_url: 'https://shop123.taobao.com/', pay_buyers: '500 ~ 1000', visitors: '1万 ~ 2万' }], total: 1 };
    else if (path.endsWith('/cancel')) { task = { ...task, status: 'cancelled' }; value = task; }
    else if (path.endsWith('/export')) { exported = path; await route.fulfill({ status: 200, headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="shop.xlsx"' }, body: 'test download' }); return; }
    await route.fulfill({ json: value });
  });
  await page.goto('/');
  await page.getByRole('group', { name: '榜单类型' }).getByRole('button', { name: '店铺榜', exact: true }).click();
  await expect(page.getByRole('heading', { name: '市场店铺榜', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '查看店铺 测试店铺' })).toHaveAttribute('href', 'https://shop123.taobao.com/');
  await page.getByLabel('类目', { exact: true }).selectOption('2');
  const times = page.getByRole('group', { name: '统计时间入口' });
  await times.getByRole('button', { name: '日', exact: true }).click();
  await page.getByLabel('日统计日期').fill('2025-01-15');
  await page.getByRole('button', { name: '开始采集', exact: true }).click();
  expect(posted).toMatchObject({ profile_id: 'shop', period_mode: 'day', anchor_date: '2025-01-15', category_id: '2' });
  await page.getByLabel('类目', { exact: true }).selectOption('1');
  expect(task.profile.params.cateId).toBe('2');
  await page.getByRole('button', { name: '停止采集', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止采集', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '采集记录', exact: true }).click();
  await page.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.getByRole('heading', { name: '市场店铺榜', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '导出 Excel', exact: true }).click();
  await expect.poll(() => exported).toBe(`/api/tasks/${task.id}/export`);
  availableCategories = availableCategories.filter(c => c.id !== '1');
  await expect(page.getByRole('alert')).toContainText('旧类目选项已失效');
  await expect(page.getByRole('button', {name:'开始采集',exact:true})).toBeDisabled();
  await expect(page.getByLabel('类目', {exact:true})).toHaveValue('1');
  await page.getByLabel('类目', {exact:true}).selectOption('2');
  await expect(page.getByRole('button', {name:'开始采集',exact:true})).toBeEnabled();
});
