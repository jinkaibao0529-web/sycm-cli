"""One isolated browser bridge per probe/task; JSON stdout is local IPC only."""
from __future__ import annotations

import hashlib
import json
import os
import random
import sys
import time

from .data import public_account_id, fields_for, entity_of, connect, fingerprint, get_task, init, normalize, root, commit_page, update_task


def emit(value):
    # ASCII IPC also works when a frozen Windows process ignores PYTHONUTF8.
    print(json.dumps(value, ensure_ascii=True), flush=True)


class MarketConnection:
    def __enter__(self):
        from tb.core.bridge import BridgeServer, BridgeSession, version_tuple
        from tb.platforms.sycm.platform import SYCM
        self.server = BridgeServer(SYCM)
        self.server.start()
        self.session = BridgeSession(self.server)
        if not self.server.extension_seen.wait(float(os.environ.get('MARKET_CONNECT_WAIT', '45'))):
            self.server.stop()
            raise RuntimeError('未连接取数桥 请打开 Chrome 并加载本工具附带的扩展')
        from .browsers import bind
        try:
            self.browser_instance = bind(self.server)
        except BaseException:
            self.server.stop()
            raise
        if version_tuple(self.server.version_of(self.browser_instance)) < version_tuple('1.2.0'):
            self.server.stop()
            raise RuntimeError('请刷新取数桥扩展 更新为本工具附带的新版')
        return self

    def ask(self, **market):
        result = self.server.submit({'market': market}, 45)
        self.session._check_who(result)
        if not (result.get('who') or {}).get('uid'):
            raise RuntimeError('浏览器尚未登录 请在生意参谋完成登录')
        if result.get('error'):
            raise RuntimeError(result['error'])
        self.account_key = hashlib.sha256(str(result['who']['uid']).encode()).hexdigest()
        self.account_label = str(result['who'].get('nick') or ('账号 ' + self.account_key[:8]))[:80]
        return result['market']

    def __exit__(self, *_):
        self.server.stop()


def cancelled(task_id):
    return (root() / f'cancel-{task_id}').exists()


def collect(task_id, resume=False):
    task = get_task(task_id)
    profile = task['profile']
    entity = entity_of(profile)
    fields = fields_for(profile)
    unit = '家店铺' if entity == 'shop' else '件商品'
    with connect() as c:
        stored = c.execute('SELECT profile,account_key FROM tasks WHERE id=?', (task_id,)).fetchone()
        profile_account = json.loads(stored['profile']).get('account_key') or stored['account_key']
        checkpoints = c.execute('SELECT * FROM task_pages WHERE task_id=? ORDER BY page', (task_id,)).fetchall()
        last_position = c.execute('SELECT max(position) FROM items WHERE task_id=?', (task_id,)).fetchone()[0]
    first_page = task['pages'] + 1 if resume else 1
    position = checkpoints[-1]['next_position'] if checkpoints else (last_position + 1 if last_position is not None and first_page > 1 else 0)
    seen = {row['fingerprint'] for row in checkpoints}
    nonempty = {key for key, (label, _) in fields.items() if first_page > 1 and label not in task['missing']}
    expected_total = task['total'] if first_page > 1 else None
    params = profile.get('params', {})
    date_range = profile.get('request_date_range') or (params.get('dateRange') if resume else None)
    expected_category = profile.get('request_category_id') or (
        params.get('cateId') or params.get('categoryId') if resume else None)
    try:
        if cancelled(task_id):
            update_task(task_id, status='cancelled', message='已取消 已保留断点')
            return
        update_task(task_id, status='running', message=f'正在连接浏览器 准备读取第 {first_page} 页')
        with MarketConnection() as conn:
            for page in range(first_page, 10001):
                if cancelled(task_id):
                    update_task(task_id, status='cancelled', message='已取消 已保留完成部分')
                    return
                if page > 1:
                    until = time.monotonic() + random.uniform(5.0, 8.0)
                    while time.monotonic() < until:
                        if cancelled(task_id):
                            update_task(task_id, status='cancelled', message='已取消 已保留完成部分')
                            return
                        time.sleep(.1)
                limit = os.environ.get('SYCM_REQUEST_LIMIT', '')
                if limit.isdigit() and page > int(limit):
                    raise RuntimeError('已达到配置的请求上限 已停止并保留完成部分')
                update_task(task_id, message=f'正在读取第 {page} 页')
                data = conn.ask(op='page', capture_id=profile['id'], page=page, signature=profile['signature'],
                                date_range=date_range, category_id=profile.get('request_category_id'), account_id=profile_account,
                                **({'checkpoint_source': {key: profile[key] for key in (
                                    'id', 'signature', 'path', 'params', 'rows_path', 'page_key', 'page_base',
                                    'token_names', 'source_page', 'captured_at') if key in profile}} if resume else {}))
                with connect() as c:
                    expected = c.execute('SELECT account_key FROM tasks WHERE id=?', (task_id,)).fetchone()[0]
                if profile_account != conn.account_key or (expected and expected != conn.account_key):
                    raise RuntimeError('账号发生变化 请登录原采集账号后继续')
                if expected_category and data.get('applied_category_id') != expected_category:
                    raise RuntimeError('返回请求类目与任务不一致 已停止 请刷新取数桥扩展后重新识别')
                if date_range and data.get('applied_date_range') != date_range:
                    raise RuntimeError('返回请求日期与任务不一致 已停止 请刷新取数桥扩展后重新识别')
                if data.get('entity_type') is not None and data['entity_type'] != entity:
                    raise RuntimeError('返回榜单类型与任务不一致 已停止 请重新识别')
                raw = data['rows']
                if not isinstance(raw, list) or any(not isinstance(r, dict) for r in raw):
                    raise RuntimeError('榜单结构发生变化 请重新识别页面')
                rows = [normalize(r, entity) for r in raw]
                if rows and not any(r.get('shop_name') or r.get('shop_id') or r.get('seller_id') if entity == 'shop' else r.get('title') or r.get('item_id') for r in rows):
                    raise RuntimeError('未识别到商品字段 请检查接口适配')
                sig = fingerprint(raw)
                if raw and sig in seen:
                    raise RuntimeError('平台返回了重复页 已停止 请检查页面分页权限')
                seen.add(sig)
                for row in rows:
                    nonempty.update(k for k, v in row.items() if v not in (None, ''))
                total = data.get('total')
                if expected_total is not None and (total is None or (not raw and total == 0)):
                    total = expected_total
                if not raw and ((total is not None and position < total) or (page > 1 and data.get('has_more') is True)):
                    raise RuntimeError('平台未返回当前页商品 已保留断点 请在原页面检查后继续')
                done = not raw or data.get('has_more') is False or (total is not None and position + len(rows) >= total)
                missing = [label for k, (label, _) in fields.items() if k not in nonempty]
                commit_page(task_id, page, rows, position, sig, total, missing, unit, conn.account_key, done)
                position += len(rows)
                expected_total = total
                if cancelled(task_id):
                    update_task(task_id, status='cancelled', message='已取消 已保留断点')
                    return
                if done:
                    return
                if not data.get('page_key'):
                    raise RuntimeError('未识别到分页参数 已保留当前页 请在原页面翻页后重新识别')
            raise RuntimeError('达到单任务页数保护上限 已保留完成部分')
    except Exception as error:
        update_task(task_id, status='cancelled' if cancelled(task_id) else 'failed', message=safe_error(error))
    finally:
        (root() / f'cancel-{task_id}').unlink(missing_ok=True)


def safe_error(error):
    # Do not leak upstream exception URLs, tokens or tracebacks to the UI.
    from tb.core.errors import AccountChanged, PluginChanged
    if isinstance(error, (AccountChanged, PluginChanged)):
        return '账号或浏览器实例发生变化 已保留断点 请使用原采集账号和浏览器继续'
    if isinstance(error, RuntimeError):
        msg = str(error)
        if 'http' not in msg.lower() and 'token' not in msg.lower() and len(msg) < 220:
            return msg
    return '浏览器取数失败 请检查登录 扩展版本与市场排行权限后重试'


def main():
    init()
    if sys.argv[1] == 'probe':
        try:
            with MarketConnection() as conn:
                reset = os.environ.get('MARKET_RESET') == '1'
                if reset:
                    from tb.core.bridge import version_tuple
                    if version_tuple(conn.server.version_of(conn.browser_instance)) < version_tuple('1.2.3'):
                        raise RuntimeError('请先将取数桥更新到 1.2.3 再重置榜单识别')
                entity = os.environ.get('MARKET_DISCOVER_ENTITY')
                workspace = os.environ.get('MARKET_EXPECTED_WORKSPACE')
                data = conn.ask(op='reset' if reset else 'inspect', discover_entity=entity, expected_workspace=workspace)
                # The first probe can bind the account before the page emits another ranking response.
                if not reset and entity and data.get('period_issues', {}).get('awaiting_rank'):
                    bound_account = conn.account_key
                    deadline = time.monotonic() + 12
                    while time.monotonic() < deadline:
                        time.sleep(2)
                        latest = conn.ask(op='inspect', account_id=bound_account)
                        if any(profile.get('entity_type') == entity for profile in latest.get('profiles', [])):
                            data = conn.ask(op='inspect', account_id=bound_account, discover_entity=entity,
                                            expected_workspace=workspace)
                            break
                for _ in range(9):
                    if not any(p.get('category_loading') for p in data.get('profiles', [])):
                        break
                    time.sleep(1)
                    data = conn.ask(op='inspect')
                categories = {str(c['id']): c for c in data.get('categories', []) if c.get('schema_version') == 2 and str(c.get('id', '')).isdigit() and int(c['id']) > 0}
                for p in data.get('profiles', []):
                    for c in p.pop('category_options', []):
                        if c.get('schema_version') == 2 and str(c.get('id', '')).isdigit() and int(c['id']) > 0:
                            categories[str(c['id'])] = c
                    p.pop('category_loading', None)
                    p.pop('account_scope', None)
                data['categories'] = list(categories.values())
                for p in data.get('profiles', []):
                    p['account_key'] = conn.account_key
                    p['account_id'] = public_account_id(conn.account_key)
                    p['account_label'] = conn.account_label
                    p['browser_instance'] = conn.browser_instance
                    category = categories.get(str(p.get('params', {}).get('cateId') or p.get('params', {}).get('categoryId')))
                    p.pop('category_label', None)
                    if category:
                        p['category_label'] = category.get('label') or category['name']
                emit({'ok': True, **data, 'account_id': public_account_id(conn.account_key), 'account_label':conn.account_label, 'browser_instance': conn.browser_instance, 'extension_version': conn.server.version_of(conn.browser_instance)})
        except Exception as error:
            from .browsers import BrowserChoiceRequired
            if isinstance(error, BrowserChoiceRequired):
                emit({'ok': False, 'message': str(error), 'profiles': [], 'browsers': error.browsers,
                      'browser_instance': error.selected, 'browser_selection_required': True})
            else:
                emit({'ok': False, 'message': safe_error(error), 'profiles': []})
        return
    collect(sys.argv[2], resume="--resume" in sys.argv[3:])


if __name__ == '__main__':
    main()
