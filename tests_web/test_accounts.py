import json
from types import SimpleNamespace
import pytest
from fastapi.testclient import TestClient
from market_web.app import create_app
from market_web.data import connect,init,now,public_account_id,get_task,register_account

@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.setenv('MARKET_STATE_DIR',str(tmp_path))
    with TestClient(create_app()) as c:yield c

def add_task(id,key,label=None):
    profile={'id':'p','entity_type':'item','params':{'cateId':'1'},'account_key':key,'account_scope':key}
    if label:profile['account_label']=label
    with connect() as db:db.execute('INSERT INTO tasks(id,status,created_at,updated_at,profile) VALUES (?,?,?,?,?)',(id,'completed',now(),now(),json.dumps(profile)))

def test_legacy_account_migration_preserves_task_and_filters_history(client):
    add_task('a','private-A');add_task('b','private-B');init()
    aid=public_account_id('private-A');bid=public_account_id('private-B')
    register_account(aid,'店铺甲','browser');register_account(bid,'店铺乙','browser')
    assert get_task('a')['profile']['account_id']==aid
    assert get_task('a')['profile']['account_label']=='店铺甲'
    assert [t['id'] for t in client.get('/api/tasks',params={'account_id':aid}).json()['tasks']]==['a']
    assert [t['id'] for t in client.get('/api/tasks',params={'account_id':bid}).json()['tasks']]==['b']
    out=client.get('/api/accounts');assert len(out.json()['accounts'])==2
    assert 'private-A' not in client.get('/api/tasks').text and 'account_key' not in out.text

def test_account_probe_mismatch_clears_sources_and_categories(client,monkeypatch):
    aid=public_account_id('A');bid=public_account_id('B')
    p={'id':'source-B','params':{'cateId':'2'},'account_key':'B','account_id':bid}
    reply={'ok':True,'account_id':bid,'account_label':'店铺乙','browser_instance':'one','profiles':[p],'categories':[{'id':'2','name':'乙类目'}]}
    monkeypatch.setattr('market_web.app.subprocess.run',lambda *a,**kw:SimpleNamespace(stdout=json.dumps(reply)))
    monkeypatch.setattr('market_web.browsers.remember',lambda *a:None)
    c=client.app.state.coordinator;c.profiles={'old-A':{}};c.categories={'1':{}}
    c._probe('one',aid)
    assert c.profiles=={} and c.sources=={} and c.categories=={}
    assert not c.connection['ok'] and c.connection['selected_account_id']==aid
    assert '账号不同' in c.connection['message']
    c._probe('one',bid)
    assert c.connection['ok'] and c.connection['account_id']==bid
    assert all(p['account_key']=='B' for p in c.profiles.values())

