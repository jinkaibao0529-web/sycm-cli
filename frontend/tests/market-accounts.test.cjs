const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');const fs=require('node:fs');const crypto=require('node:crypto');
test('account mismatch stops before querying or injecting any platform page',async()=>{
 let tabQueries=0;
 const context=vm.createContext({loginNow:async()=>({uid:'B',nick:'店铺乙'}),crypto:crypto.webcrypto,TextEncoder,
  chrome:{tabs:{query:async()=>{tabQueries++;return[];}}}});
 vm.runInContext(fs.readFileSync('../extension/unpacked/market-bridge.js','utf8'),context);
 const expected=crypto.createHash('sha256').update('A').digest('hex');
 const r=await context.handleMarket({id:'job',launch:'https://sycm.taobao.com/robots.txt',market:{op:'page',account_id:expected}});
 assert.match(r.error,/账号发生变化/);assert.equal(tabQueries,0);
});

test('reset clears only the verified account and rejects a stale account selection', async () => {
 const removed = [];
 const context = vm.createContext({loginNow:async()=>({uid:'A'}),crypto:crypto.webcrypto,TextEncoder,
  chrome:{tabs:{query:async()=>[]},storage:{local:{remove:async keys=>removed.push(...keys)}}}});
 vm.runInContext(fs.readFileSync('../extension/unpacked/market-bridge.js','utf8'),context);
 const scope = uid => crypto.createHash('sha256').update('market-account:' + crypto.createHash('sha256').update(uid).digest('hex')).digest('hex');
 const reset = expected_workspace => context.handleMarket({id:'job',launch:'https://sycm.taobao.com/robots.txt',market:{op:'reset',expected_workspace}});
 assert.match((await reset(scope('B'))).error,/账号已变化/);
 assert.deepEqual(removed,[]);
 assert.equal((await reset(scope('A'))).market.profiles.length,0);
 assert.deepEqual(removed,['market_profiles_v4:A','market_categories_v4:A']);
});
