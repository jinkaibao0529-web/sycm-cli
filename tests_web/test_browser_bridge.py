import json
import threading
import urllib.error
import urllib.request

import pytest

from market_web.browsers import BrowserChoiceRequired, bind, remember, remembered
from tb.core.bridge import BridgeServer, JobBox, _Handler
from tb.platforms.sycm.platform import SYCM


def test_probe_waits_for_newly_observed_ranking_without_a_second_click(monkeypatch):
    from market_web import worker

    messages = []
    commands = []

    class Connection:
        account_key = 'original-account'
        account_label = 'Original'
        browser_instance = 'one'
        server = type('Server', (), {'version_of': lambda self, instance: '1.2.3'})()

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def ask(self, **command):
            commands.append(command)
            if len(commands) == 1:
                return {'profiles': [], 'period_issues': {'awaiting_rank': True}}
            return {'profiles': [{'entity_type': 'item'}]}

    monkeypatch.setenv('MARKET_DISCOVER_ENTITY', 'item')
    monkeypatch.delenv('MARKET_RESET', raising=False)
    monkeypatch.setattr(worker.sys, 'argv', ['market-worker', 'probe'])
    monkeypatch.setattr(worker, 'init', lambda: None)
    monkeypatch.setattr(worker, 'emit', messages.append)
    monkeypatch.setattr(worker, 'MarketConnection', Connection)
    monkeypatch.setattr(worker.time, 'sleep', lambda _: None)
    worker.main()

    assert len(commands) == 3
    assert commands[1]['account_id'] == commands[2]['account_id'] == 'original-account'
    assert commands[2]['discover_entity'] == 'item'
    assert messages[0]['ok'] is True
    assert messages[0]['profiles'][0]['entity_type'] == 'item'


def test_jobs_target_instances_and_discard_timeouts():
    box=JobBox()
    box.put({'id':'a','to':'one'})
    box.put({'id':'b','to':'two'})
    assert box.take('two',0)['id']=='b'
    assert box.take('two',0) is None
    box.discard('a')
    assert box.take('one',0) is None


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setenv('SYCM_BRIDGE_PORT','0')
    monkeypatch.setattr(_Handler,'_origin_ok',lambda self:True)
    s=BridgeServer(SYCM)
    threading.Thread(target=s.serve_forever,daemon=True).start()
    yield s
    s.stop()


def test_other_browser_reconnect_cannot_replay_taken_job(server):
    server.pending['job']={'event':threading.Event(),'result':None}
    server.taken['job']=({'id':'job','to':'one'},'one')
    server.requeue_taken('two')
    assert server.jobs.take('one',0) is None
    assert 'job' in server.taken
    server.requeue_taken('one')
    assert server.jobs.take('one',0)['id']=='job'
    server.requeue_taken('one')
    assert server.jobs.take('one',0) is None


def test_real_http_dispatch_and_result_are_instance_bound(server):
    base=f'http://127.0.0.1:{server.port}'
    server.bound='one'
    results=[]
    t=threading.Thread(target=lambda:results.append(server.submit({'market':{'op':'inspect'}},3)))
    t.start()
    with urllib.request.urlopen(base+'/next?i=two&v=1.1.0&wait=0') as r:
        assert r.status==204
    with urllib.request.urlopen(base+'/next?i=one&v=1.1.0&wait=1') as r:
        job=json.load(r)
    def reply(instance):
        return urllib.request.urlopen(urllib.request.Request(base+'/result',data=json.dumps({'id':job['id'],'instance':instance,'market':{'profiles':[]}}).encode(),headers={'Content-Type':'application/json'}))
    with pytest.raises(urllib.error.HTTPError) as e:reply('two')
    assert e.value.code==403 and not results
    with reply('one') as r:assert r.status==200
    t.join(4)
    assert results[0]['instance']=='one' and server.version_of('one')=='1.1.0'


def test_expired_request_is_removed_from_queue(server):
    from tb.core.bridge import BridgeTimeout
    with pytest.raises(BridgeTimeout):server.submit({'market':{'op':'inspect'}},.001,to='one')
    assert server.jobs.take('one',0) is None
    assert not server.pending and not server.taken


def test_market_binding_ambiguity_and_missing_pin(monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setenv('MARKET_DISCOVERY_WAIT','0')
    monkeypatch.setenv('MARKET_BROWSER_WAIT','0')
    monkeypatch.delenv('MARKET_BROWSER_INSTANCE',raising=False)
    s=SimpleNamespace(instances=['one'],bound=None,version_of=lambda _: '1.0.0',submit=lambda *a,**k:{})
    assert bind(s)=='one' and s.bound=='one'
    s.instances=['one','two']
    with pytest.raises(BrowserChoiceRequired) as e:bind(s)
    assert len(e.value.browsers)==2
    monkeypatch.setenv('MARKET_BROWSER_INSTANCE','two')
    assert bind(s)=='two'
    s.instances=['one']
    with pytest.raises(BrowserChoiceRequired):bind(s)


def test_browser_preference_stays_local_and_roundtrips(tmp_path,monkeypatch):
    monkeypatch.setenv('MARKET_STATE_DIR',str(tmp_path))
    assert remembered()==''
    remember('one')
    assert remembered()=='one'
    assert json.loads((tmp_path/'browser.json').read_text())=={'instance':'one'}


def test_probe_success_remembers_browser_and_task_copies_pin(tmp_path,monkeypatch):
    from types import SimpleNamespace
    from fastapi.testclient import TestClient
    from market_web.app import create_app
    monkeypatch.setenv('MARKET_STATE_DIR',str(tmp_path))
    profile={'id':'p','path':'/mc/item/rank.json','params':{'dateType':'day','dateRange':'2026-10-15|2026-10-15'},'account_key':'a','browser_instance':'one','captured_at':'2026-10-27T00:00:00Z'}
    def run(*args,**kw):
        assert kw['env']['MARKET_BROWSER_INSTANCE']=='one'
        return SimpleNamespace(stdout=json.dumps({'ok':True,'profiles':[profile],'browser_instance':'one'}))
    monkeypatch.setattr('market_web.app.subprocess.run',run)
    app=create_app()
    with TestClient(app) as c:
        app.state.coordinator._probe('one')
        assert remembered()=='one'
        assert c.get('/api/connection').json()['profiles'][0]['browser_instance']=='one'
        envs=[]
        monkeypatch.setattr('market_web.app.subprocess.Popen',lambda *a,**kw:(envs.append(kw['env']) or SimpleNamespace(poll=lambda:0,wait=lambda:0)))
        monkeypatch.setattr('market_web.app.threading.Thread',lambda *a,**kw:SimpleNamespace(start=lambda:None))
        token=c.get('/api/session').json()['token']
        result=c.post('/api/tasks',headers={'X-Market-Token':token},json={'profile_id':'p'})
        assert result.status_code==201 and envs[0]['MARKET_BROWSER_INSTANCE']=='one'


def test_market_connection_checks_selected_extension_version_and_closes(monkeypatch):
    from types import SimpleNamespace
    from market_web.worker import MarketConnection
    monkeypatch.setenv('MARKET_DISCOVERY_WAIT','0')
    monkeypatch.setenv('MARKET_BROWSER_INSTANCE','old')
    stopped=[]
    server=SimpleNamespace(instances=['old','new'],extension_version='1.1.0',version_of=lambda i:'0.8.0' if i=='old' else '1.1.0',
                           start=lambda:None,stop=lambda:stopped.append(True),extension_seen=SimpleNamespace(wait=lambda _:True))
    monkeypatch.setattr('tb.core.bridge.BridgeServer',lambda _:server)
    with pytest.raises(RuntimeError,match='更新'):MarketConnection().__enter__()
    assert stopped==[True] and server.bound=='old'
