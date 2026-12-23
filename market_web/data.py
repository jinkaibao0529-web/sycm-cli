from __future__ import annotations

import hashlib
import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

FIELDS = {
    'rank': ('排名', ('rank', 'rankNum', 'ranking', 'order', 'cateRankId')),
    'rank_change': ('排名变化', ('rankChange', 'rankChangeValue', 'rankDiff', 'rankRise', 'cateRankId.cycleCqc')),
    'item_id': ('商品ID', ('itemId', 'productId', 'item_id', 'auctionId', 'item.id', 'item.itemId')),
    'title': ('商品名称', ('itemTitle', 'itemName', 'title', 'productName', 'item.title', 'item.name')),
    'keywords': ('商品关键词', ('keywords', 'keyword', 'itemKeywords', 'coreKeyword', 'coreKeyWord', 'wordList')),
    'shop_name': ('店铺名称', ('shopName', 'shopTitle', 'sellerNick', 'shop.name', 'shop.title')),
    'shop_type': ('店铺类型', ('shopType', 'shop.type')),
    'pay_buyers': ('支付买家数区间', ('payByrCnt', 'payBuyerCnt', 'payBuyerCount', 'payByrCntIndex')),
    'visitors': ('访客数区间', ('uv', 'uvIndex', 'itmUv', 'visitorCount', 'uvCnt')),
    'product_url': ('商品链接', ('itemUrl', 'detailUrl', 'productUrl', 'item.url', 'item.detailUrl')),
    'image_url': ('商品图片链接', ('picUrl', 'pictUrl', 'itemPicUrl', 'imageUrl', 'item.picUrl', 'item.pictUrl')),
}

SHOP_FIELDS = {
    'rank': ('排名', ('rank', 'rankNum', 'ranking', 'order', 'cateRankId', 'shopRankId')),
    'rank_change': ('排名变化', ('rankChange', 'rankDiff', 'rankRise', 'cateRankId.cycleCqc', 'shopRankId.cycleCqc')),
    'shop_id': ('店铺ID', ('shopId', 'shop.id', 'shop.shopId')),
    'shop_name': ('店铺名称', ('shopName', 'shopTitle', 'sellerNick', 'shop.title', 'shop.name', 'title')),
    'shop_type': ('店铺类型', ('shopType', 'shop.type')),
    'seller_id': ('卖家ID', ('sellerId', 'userId', 'shop.userId', 'shop.sellerId')),
    'pay_buyers': ('支付买家数区间', ('payByrCnt', 'payBuyerCnt', 'payBuyerCount', 'payByrCntIndex')),
    'visitors': ('访客数区间', ('uv', 'uvIndex', 'visitorCount', 'uvCnt')),
    'trade_index': ('交易指数', ('tradeIndex', 'trade.index', 'gmvIndex')),
    'sale_items': ('销售商品数区间', ('saleItemCnt',)),
    'shop_url': ('店铺链接', ('shopUrl', 'shopLink', 'shop.url', 'shop.shopUrl', 'shop.detailUrl')),
    'image_url': ('店铺图片链接', ('shopLogo', 'logo', 'shop.logo', 'shop.picUrl', 'shop.pictUrl', 'shop.pictureUrl')),
}


def entity_of(profile):
    if profile.get('entity_type') in {'item', 'shop'}:
        return profile['entity_type']
    import re
    return 'shop' if re.search(r'shop|seller|store', profile.get('path', ''), re.I) else 'item'


def fields_for(profile):
    return SHOP_FIELDS if entity_of(profile) == 'shop' else FIELDS


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def root() -> Path:
    path = Path(os.environ.get('MARKET_STATE_DIR') or Path(os.environ.get('LOCALAPPDATA', Path.cwd())) / 'SycmMarket')
    path.mkdir(parents=True, exist_ok=True)
    return path


@contextmanager
def connect():
    conn = sqlite3.connect(root() / 'market.db', timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def public_account_id(account_key):
    return hashlib.sha256(('market-account:' + str(account_key)).encode()).hexdigest()


def init():
    with connect() as c:
        c.executescript('''
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL, profile TEXT NOT NULL, pages INTEGER DEFAULT 0,
          total INTEGER, count INTEGER DEFAULT 0, message TEXT NOT NULL DEFAULT '',
          missing TEXT NOT NULL DEFAULT '[]', account_key TEXT
        );
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY, label TEXT NOT NULL, browser_instance TEXT, last_seen TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS task_pages (
          task_id TEXT NOT NULL, page INTEGER NOT NULL, next_position INTEGER NOT NULL,
          fingerprint TEXT NOT NULL, PRIMARY KEY(task_id,page)
        );
        CREATE TABLE IF NOT EXISTS items (
          task_id TEXT NOT NULL, identity TEXT NOT NULL, position INTEGER NOT NULL,
          data TEXT NOT NULL, PRIMARY KEY(task_id, identity)
        );
        ''')
        for row in c.execute('SELECT id,profile,account_key FROM tasks').fetchall():
            profile=json.loads(row['profile']); key=profile.get('account_key') or row['account_key']
            if key and not profile.get('account_id'):
                profile['account_id']=public_account_id(key)
                c.execute('UPDATE tasks SET profile=? WHERE id=?',(json.dumps(profile,ensure_ascii=False),row['id']))


def recover():
    with connect() as c:
        c.execute("UPDATE tasks SET status='interrupted',message='本地服务已重启 已保留完成部分 可从断点继续',updated_at=? WHERE status IN ('running','queued','cancelling')", (now(),))


def update_task(task_id: str, **values):
    allowed = {'status', 'pages', 'count', 'total', 'message', 'missing', 'account_key'}
    assert values.keys() <= allowed
    values['updated_at'] = now()
    with connect() as c:
        c.execute('UPDATE tasks SET ' + ','.join(k + '=?' for k in values) + ' WHERE id=?', (*values.values(), task_id))


def task_dict(row) -> dict:
    result = dict(row)
    result['profile'] = json.loads(result['profile'])
    key = result['profile'].get('account_key') or result.get('account_key')
    account_id = result['profile'].get('account_id') or (public_account_id(key) if key else None)
    if account_id:
        result['profile']['account_id'] = account_id
        with connect() as c:
            account=c.execute('SELECT label FROM accounts WHERE id=?',(account_id,)).fetchone()
        result['profile'].setdefault('account_label', account['label'] if account else '账号 ' + account_id[:8])
    params = result['profile'].get('params', {})
    result['can_resume'] = bool(
        key and result['profile'].get('browser_instance') and params.get('dateRange')
        and result['profile'].get('page_key') and result['pages'] < 10000
        and result['status'] in {'failed', 'interrupted', 'cancelled'}
        and (not result['pages'] or result['count'])
    )
    result['profile'].pop('account_key', None)
    result['profile'].pop('account_scope', None)
    result['missing'] = json.loads(result['missing'])
    result.pop('account_key', None)
    return result


def get_task(task_id):
    with connect() as c:
        r = c.execute('SELECT * FROM tasks WHERE id=?', (task_id,)).fetchone()
    return task_dict(r) if r else None


def at(obj: Any, path: str):
    for key in path.split('.'):
        if not isinstance(obj, dict):
            return None
        obj = obj.get(key)
    return obj


def display(value):
    if value is None:
        return None
    if isinstance(value, dict):
        for key in ('value', 'range', 'text', 'name'):
            if value.get(key) is not None:
                return display(value[key])
        return None
    if isinstance(value, list):
        return ' / '.join(str(v) for x in value if (v := display(x)) is not None)
    if isinstance(value, bool):
        return str(value)
    return str(value)


def normalize(row: dict, entity='item'):
    result = {}
    for key, (_, aliases) in (SHOP_FIELDS if entity == 'shop' else FIELDS).items():
        result[key] = next((v for p in aliases if (v := display(at(row, p))) not in (None, '')), None)
    b2c = at(row, 'shop.b2CShop')
    if result['shop_type'] is None and isinstance(b2c, bool):
        result['shop_type'] = '天猫' if b2c else '淘宝'
    for key in (('shop_url', 'image_url') if entity == 'shop' else ('product_url', 'image_url')):
        value = result[key]
        if value and value.startswith('//'):
            value = 'https:' + value
        result[key] = value if value and value.startswith('https://') else None
    if entity == 'shop' and not result['shop_url']:
        import re
        if re.fullmatch(r'[0-9]{1,24}', result['shop_id'] or ''):
            result['shop_url'] = f'https://shop{result["shop_id"]}.taobao.com/'
    return result


def with_shop_id(row: dict) -> dict:
    """Fill a missing shop ID from a numeric Taobao storefront hostname."""
    import re
    from urllib.parse import urlsplit

    if row.get('shop_id') or not isinstance(row.get('shop_url'), str):
        return row
    try:
        link = urlsplit(row['shop_url'])
        if link.scheme != 'https' or link.username is not None or link.password is not None:
            return row
        match = re.fullmatch(r'shop([1-9][0-9]{0,23})\.taobao\.com', link.hostname or '')
    except ValueError:
        return row
    return {**row, 'shop_id': match[1]} if match else row


def insert_rows(db, task_id, rows, position):
    for index, row in enumerate(rows):
        identity = (row.get('item_id') or row.get('shop_id') or row.get('seller_id')
                    or row.get('product_url') or row.get('shop_url') or f'unkeyed:{position + index}')
        db.execute('INSERT OR IGNORE INTO items VALUES (?,?,?,?)',
                   (task_id, identity, position + index, json.dumps(row, ensure_ascii=False)))
    return db.execute('SELECT count(*) FROM items WHERE task_id=?', (task_id,)).fetchone()[0]


def save_rows(task_id, rows, position):
    with connect() as db:
        return insert_rows(db, task_id, rows, position)


def commit_page(task_id, page, rows, position, signature, total, missing, unit, account_key, done):
    # Commit the rows and the cursor together. A killed worker cannot advance one without the other.
    with connect() as db:
        count = insert_rows(db, task_id, rows, position)
        if done and total is not None and count < total:
            raise RuntimeError('返回条数少于榜单总数 已保留断点 请检查平台榜单或重复记录')
        db.execute('INSERT INTO task_pages VALUES (?,?,?,?)',
                   (task_id, page, position + len(rows), signature))
        message = f'已读取 {page} 页 共 {count} {unit}'
        status = 'running'
        if done:
            status = 'completed'
            message = '采集完成 数据已保存在本机' if count else (
                '该周期未返回店铺数据' if unit == '家店铺' else '该周期未返回商品数据')
        db.execute("""UPDATE tasks SET pages=?,count=?,total=?,missing=?,message=?,account_key=?,
                   status=CASE WHEN status='cancelling' THEN status ELSE ? END,updated_at=? WHERE id=?""",
                   (page, count, total, json.dumps(missing, ensure_ascii=False), message,
                    account_key, status, now(), task_id))


def fingerprint(rows):
    return hashlib.sha256(json.dumps(rows, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def register_account(account_id, label, browser_instance):
    label = str(label or ('账号 ' + account_id[:8]))[:80]
    with connect() as c:
        c.execute('INSERT INTO accounts VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,browser_instance=excluded.browser_instance,last_seen=excluded.last_seen',
                  (account_id,label,browser_instance,now()))
    return label


def account_list():
    with connect() as c:
        records = {r['id']: dict(r) for r in c.execute('SELECT * FROM accounts')}
        for r in c.execute('SELECT profile,account_key FROM tasks'):
            p=json.loads(r['profile']); private=p.get('account_key') or r['account_key']; key=p.get('account_id') or (public_account_id(private) if private else None)
            if key and key not in records:
                records[key]={'id':key,'label':p.get('account_label') or '账号 '+key[:8],'browser_instance':p.get('browser_instance'),'last_seen':''}
    return sorted(records.values(),key=lambda a:a['last_seen'],reverse=True)
