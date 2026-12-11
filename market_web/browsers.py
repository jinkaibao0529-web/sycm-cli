"""Market-workbench adaptation of upstream instance-bound browser dispatch."""
import json
import os
import time

from .data import root


class BrowserChoiceRequired(RuntimeError):
    def __init__(self, message, browsers, selected=None):
        super().__init__(message)
        self.browsers = browsers
        self.selected = selected


def remembered():
    try:
        return json.loads((root() / 'browser.json').read_text(encoding='utf-8')).get('instance') or ''
    except (OSError, ValueError, AttributeError):
        return ''


def remember(instance):
    path = root() / 'browser.json'
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps({'instance': instance}), encoding='utf-8')
    temporary.replace(path)


def candidates(server):
    out = []
    for instance in list(server.instances):
        nick = ''
        try:
            reply = server.submit({'account': {'op': 'list', 'scope': 'taobao'}}, 6, to=instance)
            nick = (((reply.get('account') or {}).get('current') or {}).get('taobao') or {}).get('nick') or ''
        except Exception:
            pass
        out.append({'id': instance, 'label': f'{str(nick)[:80] or "未登录或未响应"} · {instance}',
                    'version': server.version_of(instance) or ''})
    return out


def bind(server):
    wanted = os.environ.get('MARKET_BROWSER_INSTANCE', '')
    end = time.monotonic() + float(os.environ.get('MARKET_DISCOVERY_WAIT', '3'))
    while time.monotonic() < end:
        time.sleep(.1)
    if wanted and wanted not in server.instances:
        end = time.monotonic() + float(os.environ.get('MARKET_BROWSER_WAIT', '35'))
        while wanted not in server.instances and time.monotonic() < end:
            time.sleep(.1)
    if wanted and wanted not in server.instances:
        raise BrowserChoiceRequired('固定浏览器未连接 请打开原 Chrome 个人资料或重新选择浏览器', candidates(server), wanted)
    if not wanted:
        if len(server.instances) != 1:
            raise BrowserChoiceRequired('检测到多个取数桥 请选择本次使用的浏览器', candidates(server))
        wanted = server.instances[0]
    server.bound = wanted
    return wanted
