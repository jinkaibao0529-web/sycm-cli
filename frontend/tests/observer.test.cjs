const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const crypto = require("node:crypto");

function harness(uid = "A", market = false, readyState = "loading") {
  let nextReply = null;
  class XHR {
    open() {}
    send() {}
  }
  const requests = [];
  const response = (rows, total = 2) => ({
    status: nextReply?.status || 200,
    ok: !nextReply?.status || nextReply.status < 400,
    url: nextReply?.url || "https://sycm.taobao.com/mc/mq/item/rank.json",
    clone() {
      return this;
    },
    json: async () => (typeof nextReply === "function" ? nextReply(requests.at(-1)) : nextReply?.body) ?? { data: { data: rows, total } },
    text: async () =>
      typeof nextReply?.body === "string"
        ? nextReply.body
        : JSON.stringify((typeof nextReply === "function" ? nextReply(requests.at(-1)) : nextReply?.body) ?? { data: { data: rows, total } }),
  });
  const w = {
    fetch: async (url) => {
      requests.push(String(url));
      return response([
        { itemId: "1", itemTitle: "商品", payByrCnt: { value: "1万 ~ 2万" } },
      ]);
    },
  };
  const context = vm.createContext({
    window: w,
    document: { readyState, cookie: "_tb_token_=fresh-token" + (uid ? "; unb=" + uid : "") },
    location: {
      href: "https://sycm.taobao.com/mc/mq",
      origin: "https://sycm.taobao.com",
      pathname: market ? "/mc/free/market_rank" : "/mc/mq",
    },
    URL,
    URLSearchParams,
    Request,
    AbortSignal,
    crypto,
    XMLHttpRequest: XHR,
    console,
    setTimeout: market ? (fn => fn()) : setTimeout,
    Date,
  });
  vm.runInContext(
    fs.readFileSync("../extension/unpacked/market-observer.js", "utf8"),
    context,
  );
  return {
    w,
    requests,
    document: context.document,
    setReply: (reply) => {
      nextReply = reply;
    },
  };
}
test("distinguishes late observer startup from an explicit platform denial", async () => {
  const h = harness("A", true, "complete");
  const source = h.w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  assert.match((await source.discoverPeriods("item")).source, /才开始监听/);

  h.setReply({ body: { success: false, message: "权限不足" } });
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/item/offline/rank.json?page=2&dateType=recent7");
  await new Promise(setImmediate);
  assert.match((await source.discoverPeriods("item")).source, /权限不足/);
  assert.equal(source.inspect().length, 0);
});

test("first recognition binds the account for subsequent page requests", async () => {
  const { w } = harness("", true);
  const source = w.__sycmMarket;
  const url = "https://sycm.taobao.com/mc/mq/mkt/item/offline/rank.json?page=2&dateType=recent7&cateId=2";
  await w.fetch(url);
  await new Promise(setImmediate);
  source.bindAccount("A", "scope-A");
  assert.equal(source.inspect().length, 0);
  assert.match((await source.discoverPeriods("item")).source, /原标签页不刷新/);
  await w.fetch(url);
  await new Promise(setImmediate);
  assert.equal(source.inspect()[0].account_scope, "scope-A");
});

test("reset discards in-flight captures and allows fresh pagination", async () => {
  const { w } = harness("A", true);
  const source = w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  const url = "https://sycm.taobao.com/mc/mq/mkt/item/offline/rank.json?page=2&dateType=recent7&cateId=2";
  await w.fetch(url);
  await new Promise(setImmediate);
  const original = source.inspect()[0];
  source.resetAccount("B");
  assert.equal(source.inspect().length, 1);
  const pending = w.fetch(url);
  source.resetAccount("A");
  await pending;
  await new Promise(setImmediate);
  assert.equal(source.inspect().length, 0);
  const checkpoint = source.restoreCheckpoint(original);
  assert.equal((await source.page(checkpoint.id, 3, original.signature, null, null, checkpoint)).rows.length, 1);
  assert.equal(source.inspect().length, 0);
  await w.fetch(url);
  await new Promise(setImmediate);
  const fresh = source.inspect()[0];
  assert.notEqual(fresh.id, original.id);
  assert.equal(fresh.signature, original.signature);
  assert.equal((await source.page(fresh.id, 2, original.signature)).rows.length, 1);
});

test("historical shop rows with seller ID and rank but missing name remain readable", async () => {
  const h = harness("A", true);
  const source = h.w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  h.setReply({body:{data:{data:[{sellerId:{value:42},shop:{title:"店铺"},cateRankId:{value:1}}],total:300}}});
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/shop/offline/rank.json?page=1&dateType=month&cateId=124458005");
  await new Promise(setImmediate);
  const original=source.inspect()[0];
  h.setReply({body:{data:{data:[{sellerId:{value:43},cateRankId:{value:21}}],total:300}}});
  assert.equal((await source.page(original.id,3,original.signature)).rows.length,1);
  h.setReply({body:{data:{data:[{sellerId:{value:43}}],total:300}}});
  await assert.rejects(()=>source.page(original.id,3,original.signature));
});

test("historical shop checkpoint restores overridden category and date after cache loss", async () => {
  const h = harness("A", true);
  const source = h.w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  h.setReply({body:{data:{data:[{shopId:"42",shopName:"店铺"}],total:300}}});
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/shop/offline/rank.json?page=1&dateType=month&dateRange=2026-11-01%7C2026-11-30&cateId=50016235&rankType=gmv");
  await new Promise(setImmediate);
  const original = source.inspect()[0];
  const range = "2025-12-01|2025-12-31";
  const saved = {...original, params:{...original.params, dateRange:range, cateId:"124458005",cateName:"茶"}};
  source.resetAccount("A");
  const restored = source.restoreCheckpoint(saved, range, "124458005");
  assert.ok(restored);
  const result = await source.page(restored.id, 7, original.signature, range, "124458005", restored);
  const url = new URL(h.requests.at(-1));
  assert.equal(url.searchParams.get("page"), "7");
  assert.equal(result.applied_category_id, "124458005");
  assert.equal(result.applied_date_range, range);
  assert.equal(source.inspect().length, 0);
  assert.equal(source.restoreCheckpoint({...saved,params:{...saved.params,rankType:"other"}},range,"124458005"),null);
});

test("observes market requests only and never exposes tokens", async () => {
  const { w } = harness();
  await w.fetch("https://sycm.taobao.com/cc/item/view/top.json?page=1");
  await new Promise((r) => setImmediate(r));
  assert.equal(w.__sycmMarket.inspect().length, 0);
  await w.fetch(
    "https://sycm.taobao.com/mc/mq/item/rank.json?page=2&pageSize=10&cateId=1&token=secret&_tb_token_=also-secret",
  );
  await new Promise((r) => setImmediate(r));
  const meta = w.__sycmMarket.inspect()[0];
  assert.equal(meta.page_key, "page");
  assert(!JSON.stringify(meta).includes("secret"));
  assert.equal(meta.total, 2);
  assert.equal(meta.sample_count, 1);
});

test("restores credential-free templates after page refresh and renews CSRF token", async () => {
  const first = harness();
  await first.w.fetch(
    "https://sycm.taobao.com/mc/mq/item/rank.json?page=1&dateType=day&dateRange=2020-01-02%7C2020-01-02&token=secret",
  );
  await new Promise((r) => setImmediate(r));
  const saved = first.w.__sycmMarket.inspect();
  assert(!JSON.stringify(saved).includes("secret"));
  assert.deepEqual(Array.from(saved[0].rows_path), ["data", "data"]);
  const second = harness();
  second.w.__sycmMarket.restore(saved);
  const c = second.w.__sycmMarket.inspect()[0];
  const result = await second.w.__sycmMarket.page(
    c.id,
    1,
    c.signature,
    "2020-01-01|2020-01-01",
  );
  assert.equal(result.rows.length, 1);
  const request = new URL(second.requests.at(-1));
  assert.equal(request.searchParams.get("dateRange"), "2020-01-01|2020-01-01");
  assert.equal(request.searchParams.get("dateType"), "day");
  assert.equal(request.searchParams.get("token"), "fresh-token");
});

test("date overrides cannot change endpoint or use a wrong span", async () => {
  const { w, requests } = harness();
  await w.fetch(
    "https://sycm.taobao.com/mc/mq/item/rank.json?page=1&dateType=recent7&dateRange=2020-01-01%7C2020-01-07&cateId=1",
  );
  await new Promise((r) => setImmediate(r));
  const c = w.__sycmMarket.inspect()[0];
  await assert.rejects(() =>
    w.__sycmMarket.page(c.id, 1, c.signature, "2020-02-01|2020-02-01"),
  );
  await assert.rejects(() =>
    w.__sycmMarket.page(c.id, 1, c.signature, "2099-01-01|2099-01-07"),
  );
  await w.__sycmMarket.page(c.id, 2, c.signature, "2020-02-01|2020-02-07");
  const u = new URL(requests.at(-1));
  assert.equal(u.pathname, "/mc/mq/item/rank.json");
  assert.equal(u.searchParams.get("cateId"), "1");
  assert.equal(u.searchParams.get("page"), "2");
});
test("replays only captured endpoint with pagination and immutable filters", async () => {
  const { w, requests } = harness();
  await w.fetch("https://sycm.taobao.com/mc/mq/item/rank.json?page=2&cateId=1");
  await new Promise((r) => setImmediate(r));
  const c = w.__sycmMarket.inspect()[0];
  const data = await w.__sycmMarket.page(c.id, 3, c.signature);
  assert(requests.at(-1).includes("page=3&cateId=1"));
  assert.equal(data.rows.length, 1);
  await assert.rejects(() => w.__sycmMarket.page(c.id, 4, "wrong"));
  await assert.rejects(() => w.__sycmMarket.page(c.id, 0, c.signature));
});
test("keeps zero-based pageIndex after a later capture", async () => {
  const { w, requests } = harness();
  await w.fetch("https://sycm.taobao.com/mc/mq/item/rank.json?pageIndex=0");
  await new Promise((r) => setImmediate(r));
  await w.fetch("https://sycm.taobao.com/mc/mq/item/rank.json?pageIndex=1");
  await new Promise((r) => setImmediate(r));
  const c = w.__sycmMarket.inspect()[0];
  await w.__sycmMarket.page(c.id, 1, c.signature);
  assert(requests.at(-1).includes("pageIndex=0"));
});
test("ignores POST and write-like paths", async () => {
  const { w } = harness();
  await w.fetch("https://sycm.taobao.com/mc/mq/item/rank.json", {
    method: "POST",
  });
  await w.fetch("https://sycm.taobao.com/mc/mq/item/delete/rank.json");
  await new Promise((r) => setImmediate(r));
  assert.equal(w.__sycmMarket.inspect().length, 0);
});

async function capturedDay() {
  const h = harness();
  await h.w.fetch(
    "https://sycm.taobao.com/mc/mq/item/rank.json?page=1&dateType=day&dateRange=2026-10-26%7C2026-10-26",
  );
  await new Promise((r) => setImmediate(r));
  return { ...h, c: h.w.__sycmMarket.inspect()[0] };
}

test("uncaptured old dates are sent unchanged without fallback", async () => {
  const h = await capturedDay();
  await h.w.__sycmMarket.page(
    h.c.id,
    1,
    h.c.signature,
    "2025-01-15|2025-01-15",
  );
  assert.equal(
    new URL(h.requests.at(-1)).searchParams.get("dateRange"),
    "2025-01-15|2025-01-15",
  );
});

test("normal empty rows are returned without guessing permissions or expiration", async () => {
  const h = await capturedDay();
  h.setReply({ body: { success: true, data: { data: [], total: 0 } } });
  const result = await h.w.__sycmMarket.page(
    h.c.id,
    1,
    h.c.signature,
    "2025-01-15|2025-01-15",
  );
  assert.equal(result.rows.length, 0);
  assert.equal(result.total, 0);
});

for (const [message, expected] of [
  ["当前账号无权访问该周期", /明确返回权限不足/],
  ["超出查询范围 仅支持查询最近90天", /超出可查询范围.*最近90天/],
  ["请重新登录", /登录已失效/],
  ["系统繁忙", /未提供明确原因/],
])
  test("platform error classification: " + message, async () => {
    const h = await capturedDay();
    h.setReply({ body: { success: false, code: "FAILED", message } });
    const before = h.requests.length;
    await assert.rejects(
      () =>
        h.w.__sycmMarket.page(
          h.c.id,
          1,
          h.c.signature,
          "2025-01-15|2025-01-15",
        ),
      expected,
    );
    assert.equal(h.requests.length, before + 1);
    assert.equal(
      new URL(h.requests.at(-1)).searchParams.get("dateRange"),
      "2025-01-15|2025-01-15",
    );
    assert.equal(h.w.__sycmMarket.inspect().length, 1);
  });

test("unexplained 403 does not assert login expiration", async () => {
  const h = await capturedDay();
  h.setReply({ status: 403, body: "Forbidden" });
  await assert.rejects(
    () =>
      h.w.__sycmMarket.page(h.c.id, 1, h.c.signature, "2025-01-15|2025-01-15"),
    /403.*未提供明确原因/,
  );
});

test("risk words in a successful product title are not permission errors", async () => {
  const h = await capturedDay();
  h.setReply({
    body: {
      success: true,
      data: { data: [{ itemId: "1", itemTitle: "验证码产品" }], total: 1 },
    },
  });
  const result = await h.w.__sycmMarket.page(
    h.c.id,
    1,
    h.c.signature,
    "2025-01-15|2025-01-15",
  );
  assert.equal(result.rows[0].itemTitle, "验证码产品");
});


test("shop rankings use their own rows and keep the requested historical period", async () => {
  const h=harness();
  h.setReply({body:{data:{data:[{shopId:"123",shop:{title:"店铺",userId:"999"},uv:{value:"1万 ~ 2万"}}],total:1}}});
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/shop/offline/rank.json?page=1&cateId=1&dateType=month&dateRange=2020-01-01%7C2020-01-31");
  await new Promise(r=>setImmediate(r));
  const c=h.w.__sycmMarket.inspect()[0];
  assert.equal(c.entity_type,"shop");
  const result=await h.w.__sycmMarket.page(c.id,1,c.signature,"2020-02-01|2020-02-29");
  assert.equal(result.rows[0].shopId,"123");
  assert.equal(new URL(h.requests.at(-1)).searchParams.get("dateRange"),"2020-02-01|2020-02-29");
  h.setReply({body:{data:{data:[{itemId:"1",itemTitle:"商品"}],total:1}}});
  await assert.rejects(()=>h.w.__sycmMarket.page(c.id,1,c.signature,"2020-02-01|2020-02-29"),/未返回正常榜单/);
});

test("platform category trees enable fixed category overrides without inventing IDs", async () => {
  const h=harness();
  await h.w.fetch("https://sycm.taobao.com/mc/mq/item/rank.json?page=1&cateId=1&dateType=day&dateRange=2020-01-01%7C2020-01-01");
  await new Promise(r=>setImmediate(r));
  h.c=h.w.__sycmMarket.inspect()[0];
  h.setReply({body:{data:[{id:1,name:"父类",children:[{id:2,name:"子类"}]}]}});
  await h.w.fetch("https://sycm.taobao.com/common/category/tree.json");
  await new Promise(r=>setImmediate(r));
  assert(h.w.__sycmMarket.categoryOptions().some(c=>c.id==='2'&&c.label==='父类 / 子类'));
  h.setReply({body:{data:{data:[{itemId:'1',itemTitle:'商品'}],total:1}}});
  const result=await h.w.__sycmMarket.page(h.c.id,1,h.c.signature,"2025-01-15|2025-01-15",'2');
  assert.equal(result.applied_category_id,"2");
  assert.equal(result.applied_date_range,"2025-01-15|2025-01-15");
  assert.equal(new URL(h.requests.at(-1)).searchParams.get('cateId'),'2');
  const before=h.requests.length;
  await assert.rejects(()=>h.w.__sycmMarket.page(h.c.id,1,h.c.signature,"2025-01-15|2025-01-15",'999'),/类目尚未/);
  assert.equal(h.requests.length,before);
});


test("actual compressed category response tuples decode IDs and names", async()=>{
 const h=harness();h.setReply({body:{data:[[124458005,202149521,"类目甲",1],[124386002,201866203,"类目乙",0]]}});
 await h.w.fetch("https://sycm.taobao.com/mc/common/free/getCateInfo.json");await new Promise(r=>setImmediate(r));
 const cs=h.w.__sycmMarket.categoryOptions();
 assert.equal(cs.length,2);assert(cs.some(c=>c.id==='202149521'&&c.name==='类目甲'));
});

 test("root category uses current ID and rejects zero before request",async()=>{
 const h=harness();h.setReply({body:{data:[[0,124458005,"茶",1],[124458005,50016235,"黄茶",2]]}});
 await h.w.fetch("https://sycm.taobao.com/mc/common/free/getCateInfo.json");await new Promise(r=>setImmediate(r));
 const cs=h.w.__sycmMarket.categoryOptions();assert(cs.some(c=>c.id==="124458005"&&c.name==="茶"));assert(!cs.some(c=>c.id==="0"));
 h.w.__sycmMarket.restoreCategories([{id:"0",name:"茶",label:"茶"},{id:"999",name:"错名",label:"错名"}]);assert(!h.w.__sycmMarket.categoryOptions().some(c=>c.id==="999"));
 h.setReply({body:{data:{data:[{itemId:"1",itemTitle:"商品"}],total:1}}});await h.w.fetch("https://sycm.taobao.com/mc/mq/item/rank.json?page=1&cateId=1");await new Promise(r=>setImmediate(r));
 const c=h.w.__sycmMarket.inspect()[0];await h.w.__sycmMarket.page(c.id,1,c.signature,null,"124458005");assert.equal(new URL(h.requests.at(-1)).searchParams.get("cateId"),"124458005");
 const n=h.requests.length;await assert.rejects(()=>h.w.__sycmMarket.page(c.id,1,c.signature,null,"0"));assert.equal(h.requests.length,n);
 });

for(const message of ['请完成人机验证','需要安全验证'])test('human verification is stopped: '+message,async()=>{
 const h=await capturedDay();h.setReply({body:{code:0,data:{message},message}});const before=h.requests.length;
 await assert.rejects(()=>h.w.__sycmMarket.page(h.c.id,21,h.c.signature,'2025-01-15|2025-01-15'),/平台要求验证/);assert.equal(h.requests.length,before+1);
});
test('HTML human verification is not reported as schema change',async()=>{
 const h=await capturedDay();h.setReply({body:'<html><title>人机验证</title></html>'});
 await assert.rejects(()=>h.w.__sycmMarket.page(h.c.id,21,h.c.signature,'2025-01-15|2025-01-15'),/平台要求验证/);
});

test('changing accounts clears live captures and categories and rejects another account cache',async()=>{
 const h=harness('A');const source=h.w.__sycmMarket;source.bindAccount('A','scope-A');
 await h.w.fetch('https://sycm.taobao.com/mc/mq/item/rank.json?page=1&cateId=1');await new Promise(r=>setImmediate(r));
 const saved=source.inspect();assert.equal(saved.length,1);assert.equal(saved[0].account_scope,'scope-A');
 h.document.cookie='unb=B';source.bindAccount('B','scope-B');source.restore(saved);
 source.restoreCategories([{id:'1',name:'账号A类目',label:'账号A类目',schema_version:2,account_scope:'scope-A'}]);
 assert.equal(source.inspect().length,0);assert.equal(source.categoryOptions().length,0);
 await assert.rejects(()=>source.page(saved[0].id,1,saved[0].signature));
 await h.w.fetch('https://sycm.taobao.com/mc/mq/item/rank.json?page=1&cateId=2');await new Promise(r=>setImmediate(r));
 assert.equal(source.inspect()[0].params.cateId,'2');assert.equal(source.inspect()[0].account_scope,'scope-B');
});

for(const uid of ['A',''])test('late response from old or unbound account is discarded: '+uid,async()=>{
 const h=harness(uid);if(uid)h.w.__sycmMarket.bindAccount(uid,'scope-'+uid);
 const pending=h.w.fetch('https://sycm.taobao.com/mc/mq/item/rank.json?page=1&cateId=1');
 h.document.cookie='unb=B';h.w.__sycmMarket.bindAccount('B','scope-B');
 await pending;await new Promise(r=>setImmediate(r));assert.equal(h.w.__sycmMarket.inspect().length,0);
});

test("one discovery confirms six modes without reusing another account's results", async () => {
  const h = harness("A", true);
  const source = h.w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/item/offline/rank.json?page=2&dateType=month&dateRange=2026-11-01%7C2026-11-30&cateId=2&rankType=gmv");
  await new Promise(setImmediate);
  assert.equal(Object.keys(await source.discoverPeriods("item")).length, 0);
  assert.equal(source.inspect().length, 6);
  assert.equal(h.requests.length, 6);
  for (const address of h.requests.slice(1)) {
    const u = new URL(address);
    assert.equal(u.searchParams.get("page"), "1");
    assert.equal(u.searchParams.get("cateId"), "2");
    assert.equal(u.searchParams.get("rankType"), "gmv");
    assert.match(u.pathname, u.searchParams.get("dateType") === "today" ? /live/ : /offline/);
  }
  await source.discoverPeriods("item");
  assert.equal(h.requests.length, 6);
  const saved = source.inspect();
  h.document.cookie = "unb=B";
  source.bindAccount("B", "scope-B");
  source.restore(saved);
  assert.equal(source.inspect().length, 0);
  assert.match((await source.discoverPeriods("item")).source, /未收到当前账号可识别的商品榜/);
  assert.equal(h.requests.length, 6);
});

test("platform verification stops automatic discovery and leaves remaining modes unavailable", async () => {
  const h = harness("A", true);
  const source = h.w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/item/offline/rank.json?page=1&dateType=month&cateId=2");
  await new Promise(setImmediate);
  h.setReply({status: 403});
  const issues = await source.discoverPeriods("item");
  assert.match(issues.today, /验证/);
  assert.equal(source.inspect().length, 1);
  assert.equal(h.requests.length, 2);
});

test("a malformed period does not block later shop periods and each response supplies its own rows path", async () => {
  const h = harness("A", true);
  const source = h.w.__sycmMarket;
  source.bindAccount("A", "scope-A");
  const shops = [{shopId:"42", shopName:"店铺"}];
  h.setReply({body:{data:{data:shops}}});
  await h.w.fetch("https://sycm.taobao.com/mc/mq/mkt/shop/offline/rank.json?page=2&dateType=month&cateId=2");
  await new Promise(setImmediate);
  h.setReply(address => new URL(address).searchParams.get("dateType") === "recent7"
    ? {code:0,data:{}} : {code:0,result:{list:shops}});
  const issues = await source.discoverPeriods("shop");
  assert.match(issues.recent7,/未确认/);
  const results = source.inspect();
  assert.equal(results.length,5);
  assert(results.every(p => p.entity_type === "shop"));
  assert.deepEqual(Array.from(results.find(p => p.params.dateType === "week").rows_path),["result","list"]);
});

test("a ranked item with a valid ID and no title does not stop the whole page", async () => {
  const h = await capturedDay();
  h.setReply({body:{code:0,data:{data:[
    {itemId:{value:"12345678901234567890"},cateRankId:{value:132},item:{itemId:"12345678901234567890"}}
  ],recordCount:300}}});
  const result = await h.w.__sycmMarket.page(h.c.id,14,h.c.signature,"2025-01-15|2025-01-15");
  assert.equal(result.total,300);
  assert.equal(result.rows[0].cateRankId.value,132);
  h.setReply({body:{code:0,data:{data:[{itemId:{value:"12345678901234567890"}}]}}});
  await assert.rejects(()=>h.w.__sycmMarket.page(h.c.id,14,h.c.signature,"2025-01-15|2025-01-15"),/未返回正常榜单/);
});

test("challenge URL in a JSON response produces a verification stop", async () => {
  const h = await capturedDay();
  h.setReply({body:{code:0,data:{url:"https://sycm.taobao.com/_____tmd_____/punish"}}});
  await assert.rejects(()=>h.w.__sycmMarket.page(h.c.id,14,h.c.signature,"2025-01-15|2025-01-15"),/平台要求验证/);
});
