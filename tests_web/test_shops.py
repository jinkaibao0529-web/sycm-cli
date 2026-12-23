import io
import json
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from market_web.app import create_app
from market_web.data import connect, get_task, init, normalize, now, save_rows, update_task
from market_web.export_name import download_names
from market_web.periods import matching, source_groups
from market_web.xlsx import workbook


@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setenv('MARKET_STATE_DIR',str(tmp_path))
    with TestClient(create_app()) as c:yield c


def profile():
    return {'id':'shop-source','entity_type':'shop','path':'/mc/mq/mkt/shop/offline/rank.json',
            'params':{'dateType':'day','dateRange':'2026-10-15|2026-10-15','cateId':'1'},
            'source_page':'https://sycm.taobao.com/mc/free/market_rank','account_key':'a','browser_instance':'one',
            'captured_at':'2026-10-27T00:00:00Z','signature':'observed-shop'}


def seed(status='completed'):
    init();id=uuid.uuid4().hex
    with connect() as c:c.execute('INSERT INTO tasks(id,status,created_at,updated_at,profile) VALUES (?,?,?,?,?)',(id,status,now(),now(),json.dumps(profile())))
    return id


def test_shop_and_item_sources_and_period_templates_are_separate():
    shop=profile();item={**shop,'id':'item','entity_type':'item','path':'/mc/item/rank.json'}
    assert len(source_groups([shop,item]))==2
    assert [p['id'] for p in matching([shop,item],shop,'day')]==['shop-source']


def test_shop_normalization_links_and_long_ids():
    row=normalize({'shopId':'12345678901234567890','shop':{'title':'店铺','b2CShop':True,'userId':'999'},'uv':{'value':'1万 ~ 2万'},'payByrCnt':{'value':'500 ~ 1000'}},'shop')
    assert row['shop_id']=='12345678901234567890' and row['seller_id']=='999'
    assert row['shop_name']=='店铺' and row['shop_type']=='天猫'
    assert row['shop_url']=='https://shop12345678901234567890.taobao.com/'
    assert row['visitors']=='1万 ~ 2万'
    assert normalize({'shopId':'bad','shopUrl':'javascript:alert(1)'},'shop')['shop_url'] is None
    assert normalize({'shopId':'1','shopUrl':'//example.com/shop'},'shop')['shop_url']=='https://example.com/shop'


def test_shop_excel_native_links_and_legacy_item_compatibility(client):
    id=seed()
    raw={'shopId':'12345678901234567890','shopName':'=SUM(1,2)','shopLogo':'//img.alicdn.com/a.jpg','shopUrl':'https://shop123.taobao.com/'}
    row=normalize(raw,'shop');count=save_rows(id,[row,row],0);update_task(id,count=count,pages=1)
    assert count==1
    t=get_task(id)
    assert download_names(t)[0]=='市场店铺榜_日_2026-10-15.xlsx'
    wb=load_workbook(io.BytesIO(workbook(t)))
    assert wb.sheetnames==['店铺榜单','采集说明']
    ws=wb['店铺榜单'];cols={v.value:i+1 for i,v in enumerate(ws[1])}
    assert ws.cell(2,cols['店铺ID']).data_type=='s'
    assert ws.cell(2,cols['店铺名称']).data_type=='s'
    assert ws.cell(2,cols['店铺链接']).hyperlink.target=='https://shop123.taobao.com/'
    assert ws.cell(2,cols['店铺链接']).font.underline=='single'
    assert ws.cell(2,cols['店铺图片链接']).hyperlink.target=='https://img.alicdn.com/a.jpg'
    assert not any(c.data_type=='f' for sheet in wb for row in sheet for c in row)
    wb.close()


def test_existing_shop_tasks_fill_only_ids_supported_by_their_links(client):
    task_id = seed()
    records = [
        ('https://shop12345678901234567890.taobao.com/?from=rank', None, '12345678901234567890'),
        ('https://shop42.taobao.com/', '99', '99'),
        ('https://shop42.tmall.com/', None, None),
        ('https://shop42.taobao.com.example.org/', None, None),
        ('https://name@shop42.taobao.com/', None, None),
        ('https://example.org/?shopId=42', None, None),
    ]
    rows = [{'seller_id': str(i), 'shop_url': url, 'shop_id': saved}
            for i, (url, saved, _) in enumerate(records, start=1)]
    update_task(task_id, count=save_rows(task_id, rows, 0), pages=1)
    preview = client.get(f'/api/tasks/{task_id}/items').json()['items']
    assert [row['shop_id'] for row in preview] == [expected for _, _, expected in records]
    response = client.get(f'/api/tasks/{task_id}/export')
    assert response.status_code == 200
    with io.BytesIO(response.content) as payload:
        wb = load_workbook(payload)
        sheet = wb['店铺榜单']
        columns = {cell.value: cell.column for cell in sheet[1]}
        for index, (url, _, expected) in enumerate(records, start=2):
            cell = sheet.cell(index, columns['店铺ID'])
            assert cell.value == expected
            if expected:
                assert cell.data_type == 's'
            assert sheet.cell(index, columns['卖家ID']).value == str(index - 1)
            if index == 2:
                assert sheet.cell(index, columns['店铺链接']).hyperlink.target == url
        wb.close()
    with connect() as db:
        stored = [json.loads(r[0]) for r in db.execute('SELECT data FROM items WHERE task_id=? ORDER BY position', (task_id,))]
    assert stored == rows


def test_category_selection_is_allowlisted_and_immutable(client,monkeypatch):
    p=profile();c=client.app.state.coordinator;c.profiles={p['id']:p}
    c.categories={'2':{'id':'2','name':'另一类目','label':'父类 / 另一类目'}}
    monkeypatch.setattr('market_web.app.subprocess.Popen',lambda *a,**kw:SimpleNamespace(poll=lambda:0,wait=lambda:0))
    monkeypatch.setattr('market_web.app.threading.Thread',lambda *a,**kw:SimpleNamespace(start=lambda:None))
    headers={'X-Market-Token':client.get('/api/session').json()['token']}
    r=client.post('/api/tasks',headers=headers,json={'profile_id':p['id'],'period_mode':'day','anchor_date':'2025-01-15','category_id':'2'})
    assert r.status_code==201
    task=r.json()
    assert task['profile']['params']['cateId']=='2' and task['profile']['params']['cateName']=='另一类目'
    assert task['profile']['request_category_id']=='2'
    assert p['params']['cateId']=='1'
    c.categories.clear()
    assert client.get('/api/tasks/'+task['id']).json()['profile']['params']['cateId']=='2'
    assert client.post('/api/tasks',headers=headers,json={'profile_id':p['id'],'category_id':'999'}).status_code==422


def test_shop_worker_pages_and_uses_fixed_category(client,monkeypatch):
    from market_web import worker
    id=seed('queued');calls=[]
    with connect() as c:
        p=profile();p['request_category_id']='2';p['request_date_range']='2026-10-15|2026-10-15'
        c.execute('UPDATE tasks SET profile=? WHERE id=?',(json.dumps(p),id))
    class Connection:
        account_key='a'
        def __enter__(self):return self
        def __exit__(self,*a):pass
        def ask(self,**kw):
            calls.append(kw)
            return {'rows':[{'shopId':str(kw['page']),'shopName':'店铺'}],'total':2,'page_key':'page','applied_category_id':'2','applied_date_range':'2026-10-15|2026-10-15','entity_type':'shop'}
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    monkeypatch.setattr(worker.random,'uniform',lambda *a:0)
    worker.collect(id)
    assert get_task(id)['status']=='completed' and get_task(id)['count']==2
    assert all(c['category_id']=='2' and c['date_range']=='2026-10-15|2026-10-15' for c in calls)


@pytest.mark.parametrize('category,date', [('wrong','2026-10-15|2026-10-15'),('2','2026-10-14|2026-10-14')])
def test_worker_rejects_mismatched_request_before_saving(client,monkeypatch,category,date):
    from market_web import worker
    id=seed('queued')
    with connect() as c:
        p=profile();p['request_category_id']='2';p['request_date_range']='2026-10-15|2026-10-15'
        c.execute('UPDATE tasks SET profile=? WHERE id=?',(json.dumps(p),id))
    class Connection:
        account_key='a'
        def __enter__(self):return self
        def __exit__(self,*a):pass
        def ask(self,**kw):return {'rows':[{'shopId':'1','shopName':'店铺'}],'total':1,'page_key':'page','applied_category_id':category,'applied_date_range':date}
    monkeypatch.setattr(worker,'MarketConnection',Connection)
    worker.collect(id)
    assert get_task(id)['status']=='failed' and get_task(id)['count']==0
    assert '不一致' in get_task(id)['message']

@pytest.mark.parametrize('override', [None, '0'])
def test_zero_category_is_rejected_without_task_or_subprocess(client, monkeypatch, override):
    p=profile();p['params']['cateId']='0'
    c=client.app.state.coordinator;c.profiles={p['id']:p};c.categories={'0':{'id':'0','name':'茶'}}
    def forbidden(*a,**kw):raise AssertionError('must not start network worker')
    monkeypatch.setattr('market_web.app.subprocess.Popen',forbidden)
    headers={'X-Market-Token':client.get('/api/session').json()['token']}
    body={'profile_id':p['id']}
    if override is not None:body['category_id']=override
    r=client.post('/api/tasks',headers=headers,json=body)
    assert r.status_code==422 and '类目编号无效' in r.json()['detail']
    with connect() as db:assert db.execute('SELECT COUNT(*) FROM tasks').fetchone()[0]==0
