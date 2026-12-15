"""Local stdio MCP for the MarketWorkbench HTTP API."""
from __future__ import annotations

import json
import os
import re
import sys
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations

ID = re.compile(r"[0-9a-f]{32}")
MODES = Literal["realtime", "recent7", "recent30", "day", "week", "month"]
READ = ToolAnnotations(read_only_hint=True, destructive_hint=False)
LOCAL_ACTION = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(path, payload=None, *, post=False, binary=False):
    port = int(os.environ.get("MARKET_MCP_PORT", "8765"))
    endpoint = f"http://127.0.0.1:{port}/api"
    headers = {}
    data = None
    if post:
        headers["X-Market-Token"] = request("/session")["token"]
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload if payload is not None else {}).encode("utf-8")
    try:
        opener = build_opener(ProxyHandler({}), NoRedirect)
        with opener.open(Request(endpoint + path, data=data, headers=headers), timeout=15) as response:
            content = response.read()
            if binary:
                return content, response.headers
            return json.loads(content)
    except HTTPError as error:
        try:
            detail = json.loads(error.read()).get("detail")
        except (ValueError, AttributeError):
            detail = None
        raise ToolError(detail if isinstance(detail, str) else f"工作台请求未完成（HTTP {error.code}）") from None
    except (OSError, URLError, ValueError):
        raise ToolError(f"无法连接本机工作台（端口 {port}）。请先启动 MarketWorkbench.exe。") from None


def task_path(task_id):
    if not ID.fullmatch(task_id):
        raise ToolError("请填写采集记录中的完整任务 ID")
    return "/tasks/" + task_id


def summarize(task):
    profile = task["profile"]
    params = profile.get("params", {})
    result = {k: task.get(k) for k in ("id", "status", "pages", "count", "total", "message", "can_resume")}
    result["task_scope"] = {
        "account_id": profile.get("account_id"), "account": profile.get("account_label"),
        "entity": profile.get("entity_type"), "category_id": params.get("cateId") or params.get("categoryId"),
        "category": profile.get("category_label"), "date_range": params.get("dateRange"),
        "period": params.get("dateType"),
    }
    if task.get("can_resume"):
        result["next_page"] = task["pages"] + 1
    return result


def build():
    server = MCPServer(name="market-workbench", title="市场观察本地工作台",
                       instructions="通过同一台电脑的市场观察工作台操作。先识别目标账号和榜单。续采必须使用原任务ID，沿用原账号、类目和日期。平台要求人机验证时请由用户在原Chrome完成。")

    @server.tool(annotations=READ)
    def list_accounts() -> dict:
        """查看本机记录的账号及上次识别的账号。切换登录请在 Chrome 手动完成。"""
        connection = request("/connection")
        return {**request("/accounts"), "recognized_account_id": connection.get("account_id"),
                "status": connection.get("status")}

    @server.tool(annotations=LOCAL_ACTION)
    def identify_rankings(entity: Literal["item", "shop"] = "item", account_id: str = "",
                          browser_instance: str | None = None) -> dict:
        """识别已登录账号及商品或店铺榜。指定账号时要求当前 Chrome 登录匹配。首次请先打开平台对应榜单。"""
        payload = {"discover_entity": entity}
        if account_id:
            payload["account_id"] = account_id
        if browser_instance is not None:
            payload["browser_instance"] = browser_instance
        current = request("/connection/check", payload, post=True)
        until = time.monotonic() + 110
        while current.get("status") == "checking" and time.monotonic() < until:
            time.sleep(0.75)
            current = request("/connection")
        return {key: current[key] for key in ("status", "message", "account_id", "account_label",
                "browser_instance", "browsers", "profiles", "categories", "period_issues") if key in current}

    @server.tool(annotations=READ)
    def ranking_periods(profile_id: str) -> dict:
        """查询榜单来源可用的周期及日期范围。来源 ID 由 identify_rankings 返回。"""
        return request("/periods?" + urlencode({"profile_id": profile_id}))

    @server.tool(annotations=LOCAL_ACTION)
    def start_collection(profile_id: str, period_mode: MODES, anchor_date: str | None = None,
                         category_id: str | None = None) -> dict:
        """按已识别的来源创建新采集。日、周、月可传 YYYY-MM-DD。返回任务 ID，用 task_progress 跟踪。"""
        payload = {"profile_id": profile_id, "period_mode": period_mode,
                   "anchor_date": anchor_date, "category_id": category_id}
        return summarize(request("/tasks", payload, post=True))

    @server.tool(annotations=READ)
    def list_tasks(account_id: str = "") -> list[dict]:
        """查找采集记录和可续采断点。可按账号过滤。"""
        query = "?" + urlencode({"account_id": account_id}) if account_id else ""
        return [summarize(task) for task in request("/tasks" + query)["tasks"]]

    @server.tool(annotations=READ)
    def task_progress(task_id: str) -> dict:
        """查看任务进度、原账号、类目、日期和可续采页码。"""
        return summarize(request(task_path(task_id)))

    @server.tool(annotations=READ)
    def read_results(task_id: str, page: int = 1, page_size: int = 20, q: str = "") -> dict:
        """分页读取原任务已保存的商品或店铺数据。支持搜索，单页最多100条。"""
        return request(task_path(task_id) + "/items?" + urlencode({"page": page, "page_size": page_size, "q": q}))

    @server.tool(annotations=LOCAL_ACTION)
    def resume_collection(task_id: str) -> dict:
        """从下一未保存页继续原任务。只传任务 ID，沿用保存的账号、类目、日期及浏览器。"""
        return summarize(request(task_path(task_id) + "/resume", post=True))

    @server.tool(annotations=LOCAL_ACTION)
    def export_excel(task_id: str) -> dict:
        """导出已完成或已停止任务，返回本地 Excel 路径。已有文件会保留。"""
        path = task_path(task_id)
        task = summarize(request(path))
        data, headers = request(path + "/export", binary=True)
        suggested = unquote(headers.get("Content-Disposition", "").partition("filename*=UTF-8''")[2])
        filename = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", suggested)
        if not filename.endswith(".xlsx"):
            filename = f"市场榜单_{task_id}.xlsx"
        configured = os.environ.get("MARKET_MCP_EXPORT_DIR")
        root = Path(configured).expanduser() if configured else Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "SycmMarket" / "exports"
        try:
            folder = (root / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8])).resolve()
            folder.mkdir(parents=True)
            destination = folder / filename
            destination.write_bytes(data)
        except OSError:
            raise ToolError("无法保存 Excel，请检查导出目录是否可写") from None
        return {"file_path": str(destination), "task": task}

    return server


if __name__ == "__main__":
    if "--check" in sys.argv[1:]:
        build()
        print("market-workbench MCP ready", file=sys.stderr)
    else:
        build().run()
