from __future__ import annotations

import asyncio
import io
import json
import os
import secrets
import subprocess
import sys
import threading
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from typing import Literal

from .data import FIELDS, connect, entity_of, get_task, init, now, recover, root, task_dict, update_task, with_shop_id

PROJECT = Path(getattr(sys, '_MEIPASS', Path(__file__).resolve().parent.parent))
FRONTEND = PROJECT / 'frontend' / 'dist'
EXTENSION = (Path(sys.executable).parent / 'extension' / 'unpacked') if getattr(sys, 'frozen', False) else PROJECT / 'extension' / 'unpacked'
ACTIVE = {'queued', 'running', 'cancelling'}


def worker_command(*args):
    if getattr(sys, 'frozen', False):
        return [sys.executable, '--worker', *args]
    return [sys.executable, '-m', 'market_web.worker', *args]


class TaskInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    profile_id: str = Field(min_length=1, max_length=100)
    period_mode: Literal['realtime', 'recent7', 'recent30', 'day', 'week', 'month'] | None = None
    anchor_date: str | None = Field(default=None, max_length=10)
    category_id: str | None = Field(default=None, pattern=r'^[0-9]{1,24}$')


class BrowserInput(BaseModel):
    discover_entity: Literal["item", "shop"] | None = None
    account_id: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')
    model_config = ConfigDict(extra='forbid')
    browser_instance: str | None = Field(default=None, pattern=r'^[a-zA-Z0-9_-]{0,64}$')
    reset: bool = False


class Coordinator:
    def __init__(self):
        self.lock = threading.Lock()
        self.connection = {'ok': False, 'status': 'idle', 'message': '尚未检查浏览器连接', 'profiles': []}
        self.profiles = {}
        self.sources = {}
        self.categories = {}
        self.process = None
        self.probing = False

    def is_active(self):
        return self.process is not None and self.process.poll() is None

    def launch_probe(self, browser_instance=None, account_id=None, discover_entity=None, reset=False):
        with self.lock:
            if self.is_active() or self.probing:
                raise HTTPException(409, '正在读取浏览器 请等待当前操作完成')
            if reset:
                if not account_id or not self.connection.get('ok') or account_id != self.connection.get('account_id'):
                    raise HTTPException(409, '请先识别并确认当前 Chrome 登录账号')
                browser_instance = self.connection.get('browser_instance')
                if not browser_instance:
                    raise HTTPException(409, '请先连接要重置的浏览器')
            self.probing = True
            self.profiles = {}
            self.sources = {}
            self.categories = {}
            self.connection = {'ok': False, 'status': 'checking', 'message': '正在等待浏览器取数桥', 'profiles': []}
        from .browsers import remembered
        threading.Thread(target=self._probe, args=(remembered() if browser_instance is None else browser_instance, account_id, discover_entity, reset), daemon=True).start()

    def _probe(self, browser_instance='', account_id=None, discover_entity=None, reset=False):
        try:
            result = subprocess.run(worker_command('probe'), cwd=PROJECT, env={**os.environ, 'PYTHONUTF8': '1', 'MARKET_BROWSER_INSTANCE': browser_instance,
                                         'MARKET_DISCOVER_ENTITY': discover_entity or '', 'MARKET_EXPECTED_WORKSPACE': account_id or '',
                                         'MARKET_RESET': '1' if reset else ''},
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8', timeout=105,
                                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            lines = [s for s in result.stdout.splitlines() if s.startswith('{')]
            data = json.loads(lines[-1]) if lines else {'ok': False, 'message': '连接检查未完成 请重试', 'profiles': []}
            if data.get('ok') and data.get('browser_instance'):
                from .browsers import remember
                remember(data['browser_instance'])
            if data.get('ok') and data.get('account_id'):
                from .data import register_account
                register_account(data['account_id'],data.get('account_label'),data.get('browser_instance'))
            if account_id and data.get('ok') and data.get('account_id') != account_id:
                data = {**data, 'ok':False, 'profiles':[], 'categories':[], 'selected_account_id':account_id,
                        'message':'Chrome当前登录账号与所选账号不同 请先在Chrome手动登录该账号 刷新商品页后重新识别'}
            with self.lock:
                self.profiles = {p['id']: p for p in data.get('profiles', [])}
                self.categories = {c['id']: c for c in data.get('categories', []) if isinstance(c, dict) and isinstance(c.get('id'), str) and c['id'].isdigit() and int(c['id']) > 0 and isinstance(c.get('name'), str)}
                for p in self.profiles.values():
                    cat = p.get('params', {}).get('cateId') or p.get('params', {}).get('categoryId')
                    if cat and str(cat).isdigit() and int(cat) > 0 and str(cat) not in self.categories:
                        name = p.get('params', {}).get('cateName') or p.get('params', {}).get('categoryName') or f'类目 {cat}'
                        self.categories[str(cat)] = {'id': str(cat), 'name': name, 'label': name}
                from .periods import source_groups
                self.sources = source_groups(list(self.profiles.values()))
                visible = [{**{k: v for k, v in p.items() if k != 'account_key'}, 'id': key} for key, p in self.sources.items()]
                self.connection = {**data, 'profiles': visible, 'categories': list(self.categories.values()), 'status': 'ready' if self.profiles else 'connected' if data.get('ok') else 'offline'}
        except Exception:
            with self.lock:
                self.connection = {'ok': False, 'status': 'offline', 'message': '连接超时 请检查 Chrome 与取数桥扩展', 'profiles': []}
        finally:
            self.probing = False

    def create(self, profile_id, period_mode=None, anchor_date=None, category_id=None):
        with self.lock:
            if self.is_active() or self.probing:
                raise HTTPException(409, '已有任务正在执行')
            profile = self.resolve(profile_id)
            if not profile:
                raise HTTPException(422, '来源尚未识别 请先检查浏览器连接')
            if anchor_date and not period_mode:
                raise HTTPException(422, '选择日期时必须指定时间入口')
            if period_mode:
                from .periods import select
                try:
                    profile = select(list(self.profiles.values()), profile, period_mode, anchor_date)
                except ValueError as error:
                    raise HTTPException(422, str(error)) from None
            if category_id is not None:
                import copy
                if not category_id.isdigit() or int(category_id) <= 0:
                    raise HTTPException(422, '类目编号无效 请重新识别并选择类目')
                category = self.categories.get(category_id)
                key = next((k for k in ('cateId', 'categoryId') if k in profile.get('params', {})), None)
                if not category or not key:
                    raise HTTPException(422, '类目尚未从平台识别 请打开平台类目选择器后重新识别')
                profile = copy.deepcopy(profile)
                profile['params'][key] = category_id
                profile['params']['cateName'] = category['name']
                profile['category_label'] = category.get('label') or category['name']
                profile['request_category_id'] = category_id
            selected_category = profile.get('params', {}).get('cateId') or profile.get('params', {}).get('categoryId')
            if selected_category is not None and (not str(selected_category).isdigit() or int(selected_category) <= 0):
                raise HTTPException(422, '类目编号无效 请重新识别并选择类目')
            profile = {**profile, 'category_schema_version': 2}
            task_id = uuid.uuid4().hex
            with connect() as c:
                c.execute('INSERT INTO tasks(id,status,created_at,updated_at,profile,total) VALUES (?,?,?,?,?,?)',
                          (task_id, 'queued', now(), now(), json.dumps(profile, ensure_ascii=False), profile.get('total')))
            return self._start_worker(task_id, profile)

    def resume(self, task_id):
        with self.lock:
            if self.is_active() or self.probing:
                raise HTTPException(409, '已有任务正在执行')
            task = require_task(task_id)
            if not task['can_resume']:
                raise HTTPException(409, '此任务没有可用断点')
            profile = task['profile']
            if (self.connection.get('ok') and self.connection.get('account_id')
                    and self.connection['account_id'] != profile.get('account_id')):
                raise HTTPException(409, '当前账号与断点所属账号不同 请在 Chrome 切回原账号并重新识别后续采')
            from .periods import china_today, mode_of
            if mode_of(profile) == 'realtime' and profile['params']['dateRange'].split('|')[-1] != china_today().isoformat():
                raise HTTPException(409, '实时任务已跨日 原日期的数据已保留')
            (root() / f'cancel-{task_id}').unlink(missing_ok=True)
            update_task(task_id, status='queued', message=f'等待从第 {task["pages"] + 1} 页继续')
            return self._start_worker(task_id, profile, resume=True)

    def _start_worker(self, task_id, profile, resume=False):
        args = ('collect', task_id, '--resume') if resume else ('collect', task_id)
        try:
            self.process = subprocess.Popen(
                worker_command(*args), cwd=PROJECT,
                env={**os.environ, 'PYTHONUTF8': '1', 'MARKET_BROWSER_INSTANCE': profile.get('browser_instance') or ''},
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            )
        except Exception:
            update_task(task_id, status='failed', message='采集进程未能启动 已保留断点')
            raise HTTPException(503, '无法启动采集进程') from None
        threading.Thread(target=self._watch, args=(self.process, task_id), daemon=True).start()
        return get_task(task_id)

    def resolve(self, profile_id):
        return self.sources.get(profile_id) or self.profiles.get(profile_id)

    def _watch(self, process, task_id):
        process.wait()
        with self.lock:
            if self.process is process and (get_task(task_id) or {}).get('status') in ACTIVE:
                update_task(task_id, status='interrupted', message='采集进程已退出 已保留断点')

    def shutdown(self):
        if self.is_active():
            self.process.terminate()
            self.process.wait(timeout=10)


def create_app():
    coordinator = Coordinator()
    csrf = secrets.token_urlsafe(32)

    @asynccontextmanager
    async def lifespan(_):
        init()
        recover()
        yield
        coordinator.shutdown()

    app = FastAPI(title='市场商品榜', docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.coordinator = coordinator

    @app.middleware('http')
    async def local_only(request: Request, call_next):
        host = request.url.hostname
        if host not in {'127.0.0.1', 'localhost', 'testserver'}:
            return JSONResponse({'detail': '仅允许本机访问'}, status_code=403)
        if request.method not in {'GET', 'HEAD', 'OPTIONS'}:
            origin = request.headers.get('origin')
            if origin and origin != str(request.base_url).rstrip('/'):
                return JSONResponse({'detail': '仅允许本地页面操作'}, status_code=403)
            if request.headers.get('x-market-token') != csrf:
                return JSONResponse({'detail': '页面会话已更新 请刷新后重试'}, status_code=403)
        response = await call_next(request)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'"
        response.headers['Cache-Control'] = 'no-store' if request.url.path.startswith('/api/') else 'no-cache'
        return response

    @app.get('/api/session')
    def session():
        return {'token': csrf, 'version': '0.4.8', 'local_only': True}

    @app.get('/api/health')
    def health():
        return {'ok': True, 'app': 'sycm-market-local'}

    @app.get('/api/connection')
    def connection():
        return coordinator.connection

    @app.get('/api/periods')
    def periods(profile_id: str):
        from .periods import catalog
        base = coordinator.resolve(profile_id)
        if not base:
            raise HTTPException(422, '来源尚未识别 请先连接浏览器')
        options = catalog(list(coordinator.profiles.values()), base)
        issues = coordinator.connection.get('period_issues', {})
        for option in options:
            mode = 'today' if option['mode'] == 'realtime' else option['mode']
            if not option['available'] and mode in issues:
                option['message'] = issues[mode]
        return {'periods': options}

    @app.post('/api/connection/check', status_code=202)
    def check(selection: BrowserInput | None = None):
        selection = selection or BrowserInput()
        coordinator.launch_probe(selection.browser_instance, selection.account_id, selection.discover_entity, reset=selection.reset)
        return coordinator.connection

    @app.get('/api/setup')
    def setup():
        return {'extension_path': str(EXTENSION), 'extension_version': '1.2.5',
                'platform_url': 'https://sycm.taobao.com/', 'steps': [
                    '在 Chrome 扩展程序页开启开发者模式', '加载本工具附带的 extension/unpacked 文件夹',
                    '登录生意参谋 打开市场排行的商品页', '刷新页面并翻页一次 然后点击识别榜单']}

    @app.get('/api/accounts')
    def accounts():
        from .data import account_list
        return {'accounts':account_list()}

    @app.get('/api/tasks')
    def tasks(account_id: str | None = None):
        with connect() as c:
            rows = c.execute("SELECT * FROM tasks WHERE (? IS NULL OR coalesce(json_extract(profile,'$.account_id'),json_extract(profile,'$.account_key'),account_key)=?) ORDER BY created_at DESC LIMIT 100",(account_id,account_id)).fetchall()
        return {'tasks': [task_dict(r) for r in rows]}

    @app.post('/api/tasks', status_code=201)
    def create_task(data: TaskInput):
        return coordinator.create(data.profile_id, data.period_mode, data.anchor_date, data.category_id)

    @app.get('/api/tasks/{task_id}')
    def task(task_id: str):
        return require_task(task_id)

    @app.post('/api/tasks/{task_id}/resume', status_code=202)
    def resume(task_id: str):
        return coordinator.resume(task_id)

    @app.post('/api/tasks/{task_id}/cancel')
    def cancel(task_id: str):
        t = require_task(task_id)
        if t['status'] in ACTIVE:
            (root() / f'cancel-{task_id}').touch()
            update_task(task_id, status='cancelling', message='正在停止当前请求 已完成数据会保留')
        return require_task(task_id)

    @app.get('/api/tasks/{task_id}/items')
    def items(task_id: str, page: int = 1, page_size: int = 20, q: str = ''):
        t = require_task(task_id)
        if page < 1 or not 1 <= page_size <= 100 or len(q) > 100:
            raise HTTPException(422, '分页或搜索条件无效')
        with connect() as c:
            where, args = 'task_id=?', [task_id]
            if q:
                where += " AND instr(lower(data), lower(?))>0"
                args.append(q)
            total = c.execute('SELECT count(*) FROM items WHERE ' + where, args).fetchone()[0]
            rows = c.execute('SELECT data FROM items WHERE ' + where + ' ORDER BY position LIMIT ? OFFSET ?', (*args, page_size, (page-1)*page_size)).fetchall()
        items = [json.loads(r[0]) for r in rows]
        if entity_of(t['profile']) == 'shop':
            items = [with_shop_id(row) for row in items]
        return {'items': items, 'total': total, 'page': page, 'page_size': page_size, 'status': t['status']}

    @app.get('/api/tasks/{task_id}/export')
    def export(task_id: str):
        t = require_task(task_id)
        if not t['count'] or t['status'] in ACTIVE:
            raise HTTPException(409, '任务结束且有榜单数据后即可导出')
        from .xlsx import workbook
        content = workbook(t)
        from .export_name import content_disposition
        return StreamingResponse(io.BytesIO(content), media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                                 headers={'Content-Disposition': content_disposition(t)})

    if (FRONTEND / 'assets').exists():
        app.mount('/assets', StaticFiles(directory=FRONTEND / 'assets'), name='assets')

    @app.get('/')
    def index():
        if not (FRONTEND / 'index.html').exists():
            return JSONResponse({'detail': '前端尚未构建 请运行 npm run build'}, status_code=503)
        return FileResponse(FRONTEND / 'index.html')

    return app


def require_task(task_id):
    if len(task_id) != 32 or any(c not in '0123456789abcdef' for c in task_id):
        raise HTTPException(404, '任务不存在')
    t = get_task(task_id)
    if not t:
        raise HTTPException(404, '任务不存在')
    return t
