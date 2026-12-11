import { test, expect } from '@playwright/test';

test('ambiguous browsers require an explicit choice and can be rediscovered', async ({ page }) => {
  const choices = [{ id: 'one', label: '账号甲 · one', version: '1.0.0' }, { id: 'two', label: '账号乙 · two', version: '1.0.0' }];
  let connection: any = { ok: false, status: 'offline', message: '检测到多个取数桥 请选择本次使用的浏览器', profiles: [], browsers: choices, browser_selection_required: true };
  const posted: any[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let value: any = {};
    if (path === '/api/session') value = { token: 'test' };
    else if (path === '/api/setup') value = { extension_path: 'C:\\sample' };
    else if (path === '/api/tasks') value = { tasks: [] };
    else if (path === '/api/connection') value = connection;
    else if (path === '/api/connection/check') {
      const body = route.request().postDataJSON(); posted.push(body);
      connection = body.browser_instance ? { ok: true, status: 'connected', profiles: [], message: '已固定浏览器', browser_instance: body.browser_instance }
        : { ok: false, status: 'offline', profiles: [], message: '请选择', browsers: choices };
      value = connection;
    }
    await route.fulfill({ json: value });
  });
  await page.goto('/');
  const picker = page.getByRole('region', { name: '选择固定浏览器' });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: '账号乙 · two' }).click();
  await expect(picker).toBeHidden();
  expect(posted[0]).toEqual({ browser_instance: 'two' });
  await page.getByRole('button', { name: '连接与设置', exact: true }).click();
  await expect(page.getByText('当前插件编号 two')).toBeVisible();
  await page.getByRole('button', { name: '重新选择浏览器', exact: true }).click();
  await expect(picker).toBeVisible();
  expect(posted[1]).toEqual({ browser_instance: '' });
});
