import io
import json
import uuid

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from market_web.app import create_app
from market_web.data import connect, get_task, init, normalize, now, save_rows, update_task
from market_web.xlsx import workbook


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv('MARKET_STATE_DIR', str(tmp_path))
    with TestClient(create_app()) as c:
        yield c


def seed(status='completed'):
    init()
    task_id = uuid.uuid4().hex
    profile = {'id':'capture', 'signature':'/mc/item/rank.json?cateId=1', 'path':'/mc/item/rank.json',
               'params':{'cateId':'1','dateRange':'2026-10-19|2026-10-25'},'source_page':'https://sycm.taobao.com/mc/rank',
               'account_key':'private-hash'}
    with connect() as c:
        c.execute('INSERT INTO tasks(id,status,created_at,updated_at,profile) VALUES (?,?,?,?,?)',
                  (task_id,status,now(),now(),json.dumps(profile)))
    rows = [normalize({'itemId':'12345678901234567890','itemTitle':'=HYPERLINK("https://invalid")','uv':{'value':'75万 ~ 100万'},'payByrCnt':{'value':'2.5万 ~ 5万'}})]
    count = save_rows(task_id, rows, 0)
    update_task(task_id,count=count,pages=1,missing='["店铺类型"]')
    return task_id


def test_normalize_ranges_and_nested_data():
    r = normalize({'item':{'itemId':123,'title':'商品'},'payByrCnt':{'value':'5000 ~ 7500'},'uv':{'range':'10万 ~ 25万'},'keywords':[{'value':'官方'},'超薄'],'picUrl':'//img.alicdn.com/a.jpg'})
    assert r['item_id']=='123' and r['title']=='商品'
    assert r['pay_buyers']=='5000 ~ 7500' and r['visitors']=='10万 ~ 25万'
    assert r['keywords']=='官方 / 超薄'
    assert r['image_url']=='https://img.alicdn.com/a.jpg'
    assert r['shop_name'] is None
    assert normalize({'itemUrl':'javascript:alert(1)'})['product_url'] is None


def test_frozen_windows_ipc_is_ascii_safe(capsys):
    from market_web.worker import emit
    emit({'message':'市场榜单已连接'})
    packet=capsys.readouterr().out
    assert packet.isascii()
    assert json.loads(packet)['message']=='市场榜单已连接'


def test_actual_market_endpoint_field_shape():
    r=normalize({'cateRankId':{'value':1,'cycleCqc':0},'coreKeyWord':{'value':'官方,正品'},
                 'itemId':{'value':123},'item':{'itemId':123,'title':'商品','detailUrl':'//item.taobao.com/item.htm?id=123','pictUrl':'//img.alicdn.com/a.jpg'},
                 'shop':{'title':'店铺','b2CShop':True},'payByrCnt':{'value':'2.5万 ~ 5万'},'uv':{'value':'75万 ~ 100万'}})
    assert all(v is not None for v in r.values())
    assert r['rank']=='1' and r['rank_change']=='0' and r['shop_type']=='天猫'


def test_rows_dedup_missing_ids_and_session_privacy(client):
    task_id = seed()
    row = normalize({'itemId':'12345678901234567890','title':'duplicate'})
    assert save_rows(task_id,[row],1)==1
    save_rows(task_id,[normalize({'title':'无ID'}),normalize({'title':'无ID'})],2)
    response=client.get('/api/tasks')
    assert 'private-hash' not in response.text and 'account_key' not in response.text
    assert client.get(f'/api/tasks/{task_id}/items?q=HYPERLINK').json()['total']==1
    assert client.get(f'/api/tasks/{task_id}/items?page=0').status_code==422
    assert client.get('/api/tasks/not-a-valid-id').status_code==404


def test_excel_text_safety_and_incomplete_provenance(client):
    task_id=seed('cancelled')
    response=client.get(f'/api/tasks/{task_id}/export')
    assert response.status_code==200
    assert 'filename*=UTF-8' in response.headers['content-disposition']
    wb=load_workbook(io.BytesIO(response.content))
    try:
        assert wb.sheetnames==['商品榜单','采集说明']
        row={cell.value: i+1 for i,cell in enumerate(wb['商品榜单'][1])}
        ws=wb['商品榜单']
        assert ws.cell(2,row['商品ID']).value=='12345678901234567890'
        assert ws.cell(2,row['商品名称']).data_type=='s'
        assert ws.cell(2,row['支付买家数区间']).value=='2.5万 ~ 5万'
        notes=dict(wb['采集说明'].iter_rows(values_only=True))
        assert '部分结果' in notes['任务状态']
        assert '店铺类型' in notes['未返回的字段']
    finally:
        wb.close()


def test_export_filename_uses_task_snapshot_after_source_changes(client):
    from urllib.parse import unquote
    task_id=seed()
    with connect() as c:
        profile=json.loads(c.execute('SELECT profile FROM tasks WHERE id=?',(task_id,)).fetchone()[0])
        profile['params'].update(dateType='day',dateRange='2026-10-15|2026-10-15')
        c.execute('UPDATE tasks SET profile=? WHERE id=?',(json.dumps(profile),task_id))
    client.app.state.coordinator.profiles={'other':{'params':{'dateType':'month','dateRange':'2026-09-01|2026-09-30'}}}
    response=client.get(f'/api/tasks/{task_id}/export')
    assert response.status_code==200
    assert unquote(response.headers['content-disposition'].split("filename*=UTF-8''")[1])=='市场商品榜_日_2026-10-15.xlsx'


def test_native_hyperlink_relationships_and_empty_links(client):
    from zipfile import ZipFile
    task_id=seed()
    with connect() as c:
        r=json.loads(c.execute('SELECT data FROM items WHERE task_id=?',(task_id,)).fetchone()[0])
        r['product_url']='https://item.taobao.com/item.htm?id=123&foo=bar'
        r['image_url']='https://img.alicdn.com/example.jpg'
        c.execute('UPDATE items SET data=? WHERE task_id=?',(json.dumps(r),task_id))
    payload=client.get(f'/api/tasks/{task_id}/export').content
    w=load_workbook(io.BytesIO(payload))
    try:
        for col,target in [('J',r['product_url']),('K',r['image_url'])]:
            cell=w['商品榜单'][col+'2']
            assert cell.value==target and cell.hyperlink.target==target
            assert cell.font.underline=='single' and cell.data_type=='s'
        source=next(row[1] for row in w['采集说明'].iter_rows() if row[0].value=='来源页面')
        assert source.hyperlink.target=='https://sycm.taobao.com/mc/rank'
        assert w['商品榜单']['D2'].data_type=='s'
        assert w['商品榜单']['C2'].value=='12345678901234567890'
    finally:w.close()
    with ZipFile(io.BytesIO(payload)) as z:
        assert b'TargetMode="External"' in z.read('xl/worksheets/_rels/sheet1.xml.rels')
        # A formula-looking product title is still safe inline text, not a formula.
        assert b'<f>' not in z.read('xl/worksheets/sheet1.xml')


def test_blank_and_unsafe_addresses_are_not_hyperlinks(client):
    from market_web.xlsx import link_cell
    from openpyxl import Workbook
    w=Workbook(write_only=True);s=w.create_sheet()
    s.append([link_cell(s,None),link_cell(s,'javascript:alert(1)'),link_cell(s,'https://user:password@example.com/')])
    b=io.BytesIO();w.save(b)
    loaded=load_workbook(io.BytesIO(b.getvalue()))
    try:
        assert all(c.hyperlink is None for c in loaded.active[1])
    finally:loaded.close()


def test_mutation_guard_and_invalid_source(client):
    assert client.post('/api/tasks',json={'profile_id':'fake'}).status_code==403
    token=client.get('/api/session').json()['token']
    headers={'X-Market-Token':token}
    assert client.post('/api/tasks',headers=headers,json={'profile_id':'fake'}).status_code==422
    assert client.post('/api/tasks',headers={**headers,'Origin':'https://evil.invalid'},json={'profile_id':'fake'}).status_code==403
    assert client.get('/api/health',headers={'Host':'evil.invalid'}).status_code==403
    assert client.get('/api/health').headers['X-Content-Type-Options']=='nosniff'


def test_cancel_running_task(client):
    task_id=seed('running')
    token=client.get('/api/session').json()['token']
    response=client.post(f'/api/tasks/{task_id}/cancel',headers={'X-Market-Token':token})
    assert response.json()['status']=='cancelling'
    assert client.get(f'/api/tasks/{task_id}/export').status_code==409


def test_restart_marks_running_task_interrupted(tmp_path,monkeypatch):
    monkeypatch.setenv('MARKET_STATE_DIR',str(tmp_path))
    task_id=seed('running')
    with TestClient(create_app()) as client:
        assert client.get(f'/api/tasks/{task_id}').json()['status']=='interrupted'


def test_account_change_preserves_committed_rows(client,monkeypatch):
    from market_web import worker
    task_id=seed('queued')
    class Connection:
        def __enter__(self):return self
        def __exit__(self,*_):pass
        def ask(self,**_):
            from tb.core.errors import AccountChanged
            raise AccountChanged('changed')
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    worker.collect(task_id)
    t=get_task(task_id)
    assert t['status']=='failed' and t['count']==1
    assert client.get(f'/api/tasks/{task_id}/items').json()['total']==1


def test_repeated_page_stops_instead_of_false_success(client,monkeypatch):
    from market_web import worker
    task_id=seed('queued')
    class Connection:
        account_key='private-hash'
        def __enter__(self):return self
        def __exit__(self,*_):pass
        def ask(self,**_):return {'rows':[{'itemId':'123','itemTitle':'商品'}],'total':5,'page_key':'page'}
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    monkeypatch.setattr(worker.random,'uniform',lambda *_:0)
    worker.collect(task_id)
    assert get_task(task_id)['status']=='failed'
    assert '重复页' in get_task(task_id)['message']


def test_pagination_completes_using_raw_row_count(client,monkeypatch):
    from market_web import worker
    task_id=seed('queued')
    with connect() as c:c.execute('DELETE FROM items WHERE task_id=?',(task_id,))
    class Connection:
        account_key='private-hash'
        def __enter__(self):return self
        def __exit__(self,*_):pass
        def ask(self,**args):return {'rows':[{'itemId':str(args['page']),'itemTitle':'商品'}],'total':2,'page_key':'page'}
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    monkeypatch.setattr(worker.random,'uniform',lambda *_:0)
    worker.collect(task_id)
    assert get_task(task_id)['status']=='completed' and get_task(task_id)['count']==2


def test_normal_empty_period_is_not_permission_failure(client,monkeypatch):
    from market_web import worker
    task_id=seed('queued')
    with connect() as c:c.execute('DELETE FROM items WHERE task_id=?',(task_id,))
    class Connection:
        account_key='private-hash'
        def __enter__(self):return self
        def __exit__(self,*_):pass
        def ask(self,**_):return {'rows':[],'total':0,'page_key':'page'}
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    worker.collect(task_id)
    t=get_task(task_id)
    assert t['status']=='completed' and t['count']==0
    assert t['message']=='该周期未返回商品数据'


@pytest.mark.parametrize('message',['平台明确返回权限不足','平台明确返回所选日期超出可查询范围','平台要求重新登录','平台拒绝此次查询 未提供明确原因'])
def test_worker_does_not_change_dates_after_failure(client,monkeypatch,message):
    from market_web import worker
    task_id=seed('queued');calls=[]
    with connect() as c:
        c.execute('DELETE FROM items WHERE task_id=?',(task_id,))
        p=json.loads(c.execute('SELECT profile FROM tasks WHERE id=?',(task_id,)).fetchone()[0]);p['request_date_range']='2025-01-15|2025-01-15'
        c.execute('UPDATE tasks SET profile=?,count=0 WHERE id=?',(json.dumps(p),task_id))
    class Connection:
        account_key='private-hash'
        def __enter__(self):return self
        def __exit__(self,*_):pass
        def ask(self,**kwargs):calls.append(kwargs);raise RuntimeError(message)
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    worker.collect(task_id)
    t=get_task(task_id)
    assert t['status']=='failed' and t['message']==message
    assert len(calls)==1 and calls[0]['date_range']=='2025-01-15|2025-01-15'


def test_verification_stops_without_retry_and_preserves_partial_rows(client,monkeypatch):
    from market_web import worker
    task_id=seed('queued');calls=[]
    class Connection:
        account_key='private-hash'
        def __enter__(self):return self
        def __exit__(self,*a):pass
        def ask(self,**kw):
            calls.append(kw['page'])
            if kw['page']==2:raise RuntimeError('平台要求验证 已停止 请在生意参谋处理后重试')
            return {'rows':[{'itemId':'12345678901234567890','itemTitle':'商品'}],'total':300,'page_key':'page'}
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    waits=[]
    monkeypatch.setattr(worker.random,'uniform',lambda a,b:(waits.append((a,b)) or 0))
    worker.collect(task_id);t=get_task(task_id)
    assert t['status']=='failed' and t['count']==1 and t['pages']==1
    assert calls==[1,2] and waits==[(5.0,8.0)]
    assert '平台要求验证' in t['message']
    response=client.get('/api/tasks/'+task_id+'/export')
    assert response.status_code==200 and '%E9%83%A8%E5%88%86%E7%BB%93%E6%9E%9C' in response.headers['content-disposition']

def test_resume_reuses_checkpoint_and_original_scope(client, monkeypatch):
    from market_web import worker
    task_id = seed('queued')
    span = '2026-10-19|2026-10-25'
    with connect() as db:
        row = db.execute('SELECT profile FROM tasks WHERE id=?', (task_id,)).fetchone()
        profile = json.loads(row['profile'])
        profile.update(browser_instance='one', page_key='page')
        db.execute('UPDATE tasks SET profile=?,pages=0,count=0 WHERE id=?', (json.dumps(profile), task_id))
        db.execute('DELETE FROM items WHERE task_id=?', (task_id,))
    calls = []
    failure = '平台要求验证'
    class Connection:
        account_key = 'private-hash'
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def ask(self, **kw):
            calls.append(kw)
            if kw['page'] == 2 and failure:
                raise RuntimeError(failure)
            return {'rows':[{'itemId':str(kw['page']), 'itemTitle':'商品'}], 'total':2,
                    'page_key':'page', 'applied_date_range':span, 'applied_category_id':'1'}

    monkeypatch.setattr(worker, 'MarketConnection', Connection)
    monkeypatch.setattr(worker.random, 'uniform', lambda *_:0)
    worker.collect(task_id)
    assert get_task(task_id)['can_resume']
    assert get_task(task_id)['pages'] == 1
    init()  # Reopen persisted state before continuing.
    failure = '账号发生变化'
    worker.collect(task_id, resume=True)
    assert get_task(task_id)['pages'] == 1 and get_task(task_id)['count'] == 1
    failure = None
    worker.collect(task_id, resume=True)
    task = get_task(task_id)
    assert (task['status'], task['pages'], task['count']) == ('completed', 2, 2)
    assert [call['page'] for call in calls] == [1, 2, 2, 2]
    assert calls[-1]['date_range'] == span and calls[-1]['account_id'] == 'private-hash'
    assert task['profile']['params'] == profile['params']


def test_legacy_resume_endpoint_uses_original_browser_and_task(client, monkeypatch):
    from types import SimpleNamespace
    task_id = seed('failed')
    with connect() as db:
        row = db.execute('SELECT profile FROM tasks WHERE id=?', (task_id,)).fetchone()
        profile = json.loads(row['profile'])
        profile.update(browser_instance='old-browser', page_key='page')
        db.execute('UPDATE tasks SET profile=?,pages=20 WHERE id=?', (json.dumps(profile), task_id))
    launches = []
    monkeypatch.setattr('market_web.app.subprocess.Popen', lambda args, **kw:
        launches.append((args, kw['env'])) or SimpleNamespace(poll=lambda:0))
    monkeypatch.setattr('market_web.app.threading.Thread', lambda **kw:SimpleNamespace(start=lambda:None))
    headers = {'X-Market-Token': client.get('/api/session').json()['token']}
    response = client.post(f'/api/tasks/{task_id}/resume', headers=headers)
    assert response.status_code == 202
    assert response.json()['id'] == task_id and response.json()['pages'] == 20
    assert launches[0][0][-3:] == ['collect', task_id, '--resume']
    assert launches[0][1]['MARKET_BROWSER_INSTANCE'] == 'old-browser'


def test_resume_with_other_connected_account_preserves_checkpoint(client, monkeypatch):
    task_id = seed('failed')
    with connect() as db:
        profile = json.loads(db.execute('SELECT profile FROM tasks WHERE id=?', (task_id,)).fetchone()[0])
        profile.update(browser_instance='old-browser', page_key='page')
        db.execute('UPDATE tasks SET profile=?,pages=6 WHERE id=?', (json.dumps(profile), task_id))
    coordinator = client.app.state.coordinator
    coordinator.connection = {'ok': True, 'account_id': 'different-account'}
    monkeypatch.setattr(coordinator, '_start_worker', lambda *args, **kwargs: pytest.fail('wrong account started'))
    headers = {'X-Market-Token': client.get('/api/session').json()['token']}
    before = get_task(task_id)
    response = client.post(f'/api/tasks/{task_id}/resume', headers=headers)
    assert response.status_code == 409
    assert '账号不同' in response.json()['detail']
    assert get_task(task_id) == before
