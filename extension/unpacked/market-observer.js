// Read-only market request discovery. Runs only on sycm, in the page's MAIN world.
// Request URLs (including anti-CSRF parameters) stay in page memory, never local storage.
(() => {
  const previous = window.__sycmMarket;
  if (previous?.version === 28) return;
  const MAX_CAPTURES = 128;
  function accountUid() {
    const value=document.cookie.split(';').map(s=>s.trim()).find(s=>s.startsWith('unb='));
    try {return value?decodeURIComponent(value.slice(4)):'';} catch {return '';}
  }
  const blocked = /(^|[/.])(add|create|update|delete|remove|save|submit|cancel|set|edit|upload|apply|bind|unbind)([/.]|$)/i;
  const sensitive = /token|cookie|session|csrf|secret|password|sign|^_$|^t$/i;
  const pageNames = ['page', 'pageNo', 'pageNum', 'currentPage', 'pageIndex'];
  const unbox = v => v && typeof v === 'object' && !Array.isArray(v) ? (v.value ?? v) : v;
  const itemRow = r => r && typeof r === 'object' &&
    (r.itemId != null || r.productId != null || r.auctionId != null || r.item?.id != null || r.item?.itemId != null) &&
    (r.itemTitle != null || r.itemName != null || r.title != null || r.item?.title != null || r.item?.name != null ||
      (/^[1-9][0-9]*$/.test(String(unbox(r.itemId ?? r.productId ?? r.auctionId ?? r.item?.id ?? r.item?.itemId))) &&
       /^[1-9][0-9]*$/.test(String(unbox(r.cateRankId ?? r.rank ?? r.rankNum ?? r.ranking)))));

  const verificationMarker = /_____tmd_____|\/punish(?:[/?]|$)|FAIL_SYS_USER_VALIDATE|FAIL_SYS_TRAFFIC_LIMIT/i;
  function requiresVerification(payload) {
    return [payload?.message, payload?.url, payload?.data?.url, payload?.data?.redirectUrl, payload?.code]
      .some(value => typeof value === 'string' && verificationMarker.test(value));
  }

  function explainedFailure(payload) {
    const raw=payload?.message||payload?.msg||payload?.errorMessage||payload?.error?.message||'';
    const message=typeof raw==='string'?raw:'';
    if(/请(?:重新)?登录|登录.{0,5}(失效|过期)|未登录/.test(message))return '平台提示登录已失效 请在生意参谋重新登录';
    if(/人机验证|安全验证|访问验证|验证码|滑块|操作过于频繁|异常请求|风控/.test(message))return '平台要求验证 已停止 请在生意参谋处理后重试';
    if(/无权|没有权限|权限不足|无权限|未订购|未开通|未购买|需要订购/.test(message))return '平台明确返回权限不足 请检查当前账号对所选周期的访问权限';
    if(/超出.{0,16}(查询|时间|日期|范围)|超过.{0,16}(保存|保留|查询|期限)|仅支持.{0,20}(天|月|年|历史|日期)|查询期限|保留期|数据已过期|历史.{0,10}(不可|不支持)/.test(message)){
      const window=message.match(/最近\s*(\d+)\s*(天|个月|月|年)/);
      return '平台明确返回所选日期超出可查询范围'+(window?'（平台提示最近'+window[1]+window[2]+'）':'');
    }
    return null;
  }

  const shopRow = r => r && typeof r === 'object' &&
    (r.shopId != null || r.sellerId != null || r.userId != null || r.shop?.shopId != null || r.shop?.id != null || r.shop?.userId != null) &&
    (r.shopName != null || r.shopTitle != null || r.sellerNick != null || r.shop?.title != null || r.shop?.name != null || r.title != null ||
      (/^[1-9][0-9]*$/.test(String(unbox(r.shopId ?? r.sellerId ?? r.userId ?? r.shop?.shopId ?? r.shop?.id ?? r.shop?.userId))) &&
       /^[1-9][0-9]*$/.test(String(unbox(r.cateRankId ?? r.shopRankId ?? r.rank ?? r.rankNum ?? r.ranking)))));
  const kindOf = url => /shop|seller|store/i.test(url.pathname) ? 'shop' : 'item';
  const rowOf = kind => kind === 'shop' ? shopRow : itemRow;
  function categoryRows(value, trail = [], depth = 0) {
    if (!value || typeof value !== 'object' || depth > 9) return;
    if (Array.isArray(value)) {
      if(value.length>=3 && /^[0-9]{1,24}$/.test(String(value[1])) && Number(value[1])>0 && typeof value[2]==='string' && value[2].trim()) {
        const id=String(value[1]);
        state.accountCatalog.set(id,{id,name:value[2].trim(),label:value[2].trim(),parent_id:String(value[0]??''),schema_version:2});
        return;
      }
      for (const node of value) categoryRows(node, trail, depth + 1); return;
    }
    const id = unbox(value.cateId ?? value.categoryId ?? value.catId ?? value.id ?? value.value);
    const name = unbox(value.cateName ?? value.categoryName ?? value.catName ?? value.name ?? value.label);
    let next = trail;
    if (id != null && typeof name === 'string' && name.trim() && /^[0-9]{1,24}$/.test(String(id)) && Number(id)>0) {
      next = [...trail, name.trim()];
      state.accountCatalog.set(String(id), {id:String(id),name:name.trim(),label:next.join(' / '),schema_version:2});
    }
    for (const [key, child] of Object.entries(value)) if (child && typeof child === 'object' && !['parent','parentNode'].includes(key)) categoryRows(child, next, depth + 1);
  }

  function findRows(value, path = [], depth = 0, kind = 'item') {
    if (depth > 6 || value == null) return null;
    if (Array.isArray(value)) {
      return value.length && value.slice(0, 3).every(rowOf(kind)) ? { path, rows: value } : null;
    }
    if (typeof value !== 'object') return null;
    for (const [key, next] of Object.entries(value)) {
      const found = findRows(next, [...path, key], depth + 1, kind);
      if (found) return found;
    }
    return null;
  }

  function totalOf(body, path) {
    let node = body;
    const parents = [node];
    for (const p of path.slice(0, -1)) { node = node?.[p]; parents.unshift(node); }
    for (const parent of parents) {
      if (!parent || typeof parent !== 'object') continue;
      for (const key of ['total', 'totalCount', 'recordCount', 'count']) {
        const n = Number(unbox(parent[key]));
        if (parent[key] != null && Number.isSafeInteger(n) && n >= 0) return n;
      }
    }
    return null;
  }

  function accepted(url) {
    return url.origin === 'https://sycm.taobao.com' &&
      /^\/(mc|market)\//.test(url.pathname) && /(?:rank|ranking)/i.test(url.pathname) &&
      /item|product|shop|seller|store/i.test(url.pathname) && !blocked.test(url.pathname);
  }

  function signature(url) {
    const u = new URL(url);
    const entries = [...u.searchParams].filter(([k]) => !sensitive.test(k) && !pageNames.includes(k));
    return u.pathname + '?' + new URLSearchParams(entries.sort((a, b) => a[0].localeCompare(b[0])));
  }

  function shape(value, depth=0) {
    if(depth>3 || value == null) return typeof value;
    if(Array.isArray(value)) return value.slice(0,4).map(v=>shape(v,depth+1));
    if(typeof value !== 'object') return typeof value;
    return Object.fromEntries(Object.entries(value).slice(0,25).map(([k,v])=>[k,shape(v,depth+1)]));
  }
  function remember(urlString, body, requestOwner = accountUid() || state.ownerUid, discovered = false, generation = state.generation) {
    try {
      if (generation !== state.generation) return;
      if(state.ownerUid && !requestOwner)return;
      const current=accountUid() || state.ownerUid;
      if(requestOwner && current && requestOwner!==current)return;
      if(current && state.ownerUid!==current)state.bindAccount(current);
      const url = new URL(urlString, location.href);
      const entity = accepted(url) ? kindOf(url) : null;
      const found = entity ? findRows(body, [], 0, entity) : null;
      if (found && !requestOwner) {
        // Keep only a reason, never adopt a response whose login was unknown.
        state.unboundRankings.add(entity);
        return;
      }
      if (url.origin === location.origin && /^\/(mc|market)\//.test(url.pathname)) {
        const issue = entity && !found ? (requiresVerification(body)
          ? '平台要求验证 请在生意参谋完成验证后重新识别'
          : explainedFailure(body) || '已收到榜单响应 但其中没有可识别的榜单行') : null;
        const summary = {shape:shape(body?.data),code:typeof body?.code === "number" ? body.code : undefined,path:url.pathname,type:typeof body?.data,keys:Object.keys(body||{}).slice(0,12),dataKeys:body?.data&&typeof body.data==='object'?Object.keys(body.data).slice(0,15):[],entity,issue};
        state.observations = [...state.observations.filter(x=>x.path!==summary.path),summary].slice(-25);
      }
      if (url.origin === location.origin && /cate|category/i.test(url.pathname) && !blocked.test(url.pathname)) categoryRows(body);
      if (!found) return;
      const sig = signature(url);
      const pageKey = pageNames.find(k => url.searchParams.has(k)) || null;
      const old = state.accountCaptures.find(c => c.signature === sig);
      const capture = {
        id: old?.id || crypto.randomUUID(), signature: sig, url: url.href,
        path: url.pathname, rowsPath: found.path, body, discovered, capturedAt: new Date().toISOString(),
        pageKey, sourcePage: location.origin + location.pathname,
        pageBase: old?.pageBase ?? (pageKey === 'pageIndex' && url.searchParams.get(pageKey) === '0' ? 0 : 1),
        params: Object.fromEntries([...url.searchParams].filter(([k]) => !sensitive.test(k) && !pageNames.includes(k))),
      };
      const captures = state.accountCaptures.filter(c => c.id !== capture.id);
      captures.unshift(capture);
      state.accountCaptures = captures.slice(0, MAX_CAPTURES);
    } catch (_) { /* Non-JSON/background traffic is not a market dataset. */ }
  }

  const periods = ['today', 'recent7', 'recent30', 'day', 'week', 'month'];
  const marketRank = /^\/mc\/mq\/mkt\/(item|shop)\/(live|offline)\/rank\.json$/;

  function periodRange(mode) {
    const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
    const current = new Date(today + 'T00:00:00Z');
    const offset = (date, days) => new Date(date.getTime() + days * 86400000);
    const yesterday = offset(current, -1);
    let start = yesterday, end = yesterday;
    if (mode === 'today') start = end = current;
    if (mode === 'recent7') start = offset(yesterday, -6);
    if (mode === 'recent30') start = offset(yesterday, -29);
    if (mode === 'week') {
      end = offset(current, -1 - (current.getUTCDay() + 6) % 7);
      start = offset(end, -6);
    }
    if (mode === 'month') {
      end = offset(current, -current.getUTCDate());
      start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    }
    return [start, end].map(date => date.toISOString().slice(0, 10)).join('|');
  }

  const originalFetch = window.fetch;
  const state = window.__sycmMarket = {
    categories: new Map(), categoryCatalogV2:new Map(), captures:[],
    accountCatalog: previous?.version>=16 ? previous.accountCatalog : new Map(),
    ownerUid: previous?.version>=16 ? previous.ownerUid : accountUid(),
    accountCaptures: previous?.version>=16 ? previous.accountCaptures : [],
    observations: [], version: 28, generation: 0, unboundRankings: new Set(),
    startedDuringLoad: previous?.startedDuringLoad ?? (document.readyState === 'loading'),
    bindAccount(uid, scope) {
      if(this.ownerUid!==uid){this.accountCaptures=[];this.accountCatalog=new Map();this.observations=[];this.categoryRefresh=null;}
      this.ownerUid=uid; this.accountScope=scope;
    },
    resetAccount(uid) {
      if (this.ownerUid !== uid || (accountUid() && accountUid() !== uid)) return;
      this.generation++;
      this.accountCaptures = [];
      this.accountCatalog = new Map();
      this.observations = [];
      this.unboundRankings.clear();
      this.categoryRefresh = null;
      this.categoryLoading = false;
    },
    refreshCategories() {
      if(this.categoryRefresh) return this.categoryRefresh;
      const resources=typeof performance === 'undefined' ? [] : performance.getEntriesByType('resource');
      const urls=new Map();
      for(const r of resources) try {
        const u=new URL(r.name,location.href);
        if(u.origin===location.origin && /^\/(mc|market|common)\//.test(u.pathname) && /cateInfo|category|cateTree/i.test(u.pathname) && !blocked.test(u.pathname)) urls.set(u.pathname,u.href);
      } catch(_) {}
      const owner=this.ownerUid;
      const generation=this.generation;
      this.categoryLoading=urls.size>0;
      this.categoryRefresh=Promise.all([...urls.values()].slice(-3).map(async url=>{
        try {
          const response=await originalFetch.call(window,url,{credentials:'include',signal:AbortSignal.timeout(8000)});
          if(response.ok) { const body=await response.json(); remember(url,body,owner,false,generation); }
        } catch(_) {}
      })).finally(()=>{if(generation===this.generation)this.categoryLoading=false;});
      return this.categoryRefresh;
    },
    inspect() {
      void this.refreshCategories();
      return this.accountCaptures.map((c,i) => ({
        discovered: !!c.discovered,
        ...(i===0 ? {category_options:this.categoryOptions(),category_loading:!!this.categoryLoading} : {}),
        account_scope:this.accountScope, id: c.id, signature: c.signature, path: c.path, params: c.params, entity_type: kindOf(new URL(c.url)),
        captured_at: c.capturedAt, page_key: c.pageKey, source_page: c.sourcePage,
        rows_path: c.rowsPath, page_base: c.pageBase ?? 1,
        token_names: [...new URL(c.url).searchParams.keys()].filter(k=>['token','_tb_token_'].includes(k)),
        sample_count: c.body ? c.rowsPath.reduce((o, k) => o?.[k], c.body)?.length || 0 : c.sampleCount || 0,
        total: c.body ? totalOf(c.body, c.rowsPath) : c.total ?? null,
      }));
    },
    categoryOptions() {
      for (const c of this.accountCaptures) {
        const id = c.params.cateId ?? c.params.categoryId;
        if (id != null && /^[1-9][0-9]{0,23}$/.test(String(id)) && !this.accountCatalog.has(String(id))) this.accountCatalog.set(String(id), {id:String(id),name:c.params.cateName || c.params.categoryName || '类目 '+id,label:c.params.cateName || c.params.categoryName || '类目 '+id,schema_version:2});
      }
      return [...this.accountCatalog.values()].map(c=>({...c,account_scope:this.accountScope}));
    },
    restoreCategories(categories) {
      for (const c of categories || []) if ((!this.accountScope || c.account_scope===this.accountScope) && c.schema_version===2 && /^[1-9][0-9]{0,23}$/.test(c.id) && typeof c.name === 'string' && typeof c.label === 'string') this.accountCatalog.set(c.id, {id:c.id,name:c.name,label:c.label,schema_version:2});
    },
    restore(profiles) {
      for (const p of profiles) {
        try {
          if(this.accountScope && p.account_scope!==this.accountScope)continue;
          if (this.accountCaptures.some(c=>c.id===p.id)) continue;
          if (!Array.isArray(p.rows_path) || p.rows_path.length>6 || !p.rows_path.every(k=>typeof k==='string')) continue;
          const u=new URL(p.path,location.origin);
          if(!accepted(u)) continue;
          for(const [k,v] of Object.entries(p.params||{})) if(!sensitive.test(k))u.searchParams.set(k,String(v));
          if(signature(u.href)!==p.signature)continue;
          if(p.page_key&&pageNames.includes(p.page_key))u.searchParams.set(p.page_key,String(p.page_base===0?0:1));
          for(const k of p.token_names||[])if(['token','_tb_token_'].includes(k))u.searchParams.set(k,'');
          this.accountCaptures.push({discovered:!!p.discovered,id:p.id,signature:p.signature,url:u.href,path:p.path,rowsPath:p.rows_path,pageKey:p.page_key,
            pageBase:p.page_base??1,params:p.params,capturedAt:p.captured_at,sourcePage:p.source_page,sampleCount:p.sample_count,total:p.total});
        } catch (_) {}
      }
      this.accountCaptures=this.accountCaptures.slice(0,MAX_CAPTURES);
    },
    restoreCheckpoint(profile, dateRange, categoryId) {
      if (!marketRank.test(profile.path) || !pageNames.includes(profile.page_key)) return null;
      const original = new URL(profile.signature, location.origin);
      if (original.origin !== location.origin || original.pathname !== profile.path || signature(original) !== profile.signature) return null;
      const originalParams = Object.fromEntries(original.searchParams);
      const savedParams = profile.params || {};
      const allowed = new Set();
      if (dateRange != null && savedParams.dateRange === dateRange) allowed.add('dateRange');
      const categoryKey = ['cateId','categoryId'].find(key => original.searchParams.has(key));
      if (categoryId != null && categoryKey && String(savedParams[categoryKey]) === String(categoryId)) {
        allowed.add(categoryKey);
        allowed.add('cateName');
        allowed.add('categoryName');
      }
      for (const key of new Set([...Object.keys(originalParams), ...Object.keys(savedParams)])) {
        if (!allowed.has(key) && originalParams[key] !== String(savedParams[key] ?? '')) return null;
      }
      const cached = this.accountCaptures;
      this.accountCaptures = [];
      try {
        this.restore([{...profile, params:originalParams, account_scope:this.accountScope}]);
        const capture = this.accountCaptures[0];
        if (capture && allowed.has(categoryKey)) {
          capture.checkpointCategory = {id:String(categoryId), name: savedParams.cateName || savedParams.categoryName || ''};
        }
        return capture;
      } finally {
        this.accountCaptures = cached;
      }
    },
    async discoverPeriods(entity) {
      if (location.pathname !== '/mc/free/market_rank') return null;
      const candidates = this.accountCaptures.filter(c => {
        const match = marketRank.exec(c.path);
        return match && match[1] === entity && c.pageKey && periods.includes(c.params.dateType);
      }).sort((a,b) => b.capturedAt.localeCompare(a.capturedAt));
      // Keep the latest source's filters, preferring an offline template for its historical modes.
      const latest = candidates.find(c => !c.discovered) || candidates[0];
      if (!this.ownerUid || !this.accountScope) return null;
      if (!latest) {
        const label = entity === 'shop' ? '店铺榜' : '商品榜';
        if (this.accountCaptures.some(c => kindOf(new URL(c.url)) === entity)) return null;
        const issue = this.observations.slice().reverse().find(o => o.entity === entity)?.issue;
        if (issue) return { source: issue };
        if (this.unboundRankings.has(entity)) return { source: '榜单先于账号识别加载 请保持原标签页不刷新 翻到未访问的一页后再识别', awaiting_rank: true };
        if (!this.startedDuringLoad) return { source: '取数桥在榜单打开后才开始监听 请刷新生意参谋榜单标签页后重新识别' };
        return { source: '取数桥已连接 但未收到当前账号可识别的' + label + '请求 原榜单正常时请保持原标签页不刷新 翻到未访问的一页后再识别', awaiting_rank: true };
      }
      const owner = this.ownerUid;
      const scope = this.accountScope;
      const filterKey = c => JSON.stringify(Object.entries(c.params)
        .filter(([key, value]) => !['dateType','dateRange','pageSize','spm','callback'].includes(key) && value !== '')
        .sort(([a],[b]) => a.localeCompare(b)));
      const same = candidates.filter(c => filterKey(c) === filterKey(latest));
      const seed = same.find(c => c.path.includes('/offline/') && !c.discovered)
        || same.find(c => c.path.includes('/offline/')) || latest;
      const existing = new Set(same.map(c => c.params.dateType));
      const failures = {};
      const deadline = Date.now() + 28000;
      for (const mode of periods) {
        if (existing.has(mode)) continue;
        if (Date.now() >= deadline) break;
        if (this.ownerUid !== owner || (accountUid() && accountUid() !== owner)) break;
        if (Object.keys(failures).length && Object.values(failures).some(reason => reason.stop)) break;
        const url = new URL(seed.url);
        url.pathname = '/mc/mq/mkt/' + entity + '/' + (mode === 'today' ? 'live' : 'offline') + '/rank.json';
        url.searchParams.set('dateType', mode);
        url.searchParams.set('dateRange', periodRange(mode));
        url.searchParams.set(seed.pageKey, String(seed.pageBase ?? 1));
        const token = document.cookie.split(';').map(s => s.trim()).find(s => s.startsWith('_tb_token_='));
        if (token) for (const name of ['token','_tb_token_']) if (url.searchParams.has(name)) url.searchParams.set(name,token.slice("_tb_token_=".length));
        if (url.searchParams.has('_')) url.searchParams.set('_', String(Date.now()));
        try {
          const response = await originalFetch.call(window, url.href, {
            credentials:'include', redirect:'manual', signal:AbortSignal.timeout(Math.min(5000, Math.max(1, deadline-Date.now())))
          });
          if (response.type === 'opaqueredirect' || [401,403,429].includes(response.status)) {
            failures[mode] = {message:'平台要求检查登录或验证 请在生意参谋处理后重新识别',stop:true};
            break;
          }
          const text = await response.text();
          let body;
          try {
            body = JSON.parse(text);
          } catch {
            failures[mode] = {message: '平台未返回榜单数据 请检查原页面是否要求验证', stop: true};
            break;
          }
          if (this.ownerUid !== owner || this.accountScope !== scope || (accountUid() && accountUid() !== owner)) break;
          const message = explainedFailure(body);
          if (requiresVerification(body)) {
            failures[mode] = {message:'平台要求验证 已停止识别 请在生意参谋处理后重试', stop:true};
            break;
          }
          const knownRows = seed.rowsPath.reduce((node,key) => node?.[key], body);
          const detected = Array.isArray(knownRows) && knownRows.every(rowOf(entity))
            ? {rows:knownRows,path:seed.rowsPath} : findRows(body, [], 0, entity);
          const rows = detected?.rows;
          if (message || !response.ok || body?.success === false ||
              (body?.code != null && !['0','200'].includes(String(body.code))) ||
              !Array.isArray(rows) || !rows.every(rowOf(entity))) {
            failures[mode] = {message:message || '平台未确认此周期 请在原榜单检查',stop:!!message && /登录|验证/.test(message)};
          } else if (rows.length) {
            remember(url.href, body, owner, true);
          } else {
            // A successful response with a known empty list still confirms the endpoint.
            const sig = signature(url);
            if (!this.accountCaptures.some(c => c.signature === sig)) {
              this.accountCaptures.unshift({...seed, id:crypto.randomUUID(), url:url.href, path:url.pathname,
                signature:sig, body, discovered:true, rowsPath:detected.path, capturedAt:new Date().toISOString(),
                params:{...seed.params,dateType:mode,dateRange:url.searchParams.get('dateRange')}});
              this.accountCaptures.length = Math.min(this.accountCaptures.length, MAX_CAPTURES);
            }
          }
        } catch {
          failures[mode] = {message:'周期识别中断 请检查生意参谋页面后重新识别',stop:true};
        }
        if (periods.slice(periods.indexOf(mode)+1).some(next => !existing.has(next)) &&
            !failures[mode]?.stop && Date.now() + 1800 < deadline) {
          await new Promise(resolve => setTimeout(resolve, 1800));
        }
      }
      return Object.fromEntries(Object.entries(failures).map(([mode,value]) => [mode,value.message]));
    },
    async page(id, page, expectedSignature, dateRange, categoryId, capture = this.accountCaptures.find(c => c.id === id)) {
      if(accountUid() && accountUid()!==this.ownerUid)throw Error('账号发生变化 请重新识别当前账号');
      const c = capture;
      if (!c || c.signature !== expectedSignature) throw Error('页面来源已变化 请重新识别市场榜单');
      if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw Error('页码无效');
      const url = new URL(c.url);
      if (!accepted(url)) throw Error('只允许已识别的市场榜单只读请求');
      if(dateRange!=null){
        if(!/^\d{4}-\d{2}-\d{2}\|\d{4}-\d{2}-\d{2}$/.test(dateRange))throw Error('统计区间无效');
        const [start,end]=dateRange.split('|');
        const days=(Date.parse(end)-Date.parse(start))/86400000;
        const spans={today:0,day:0,recent7:6,recent30:29,week:6};
        const kind=url.searchParams.get('dateType');
        if(!Number.isInteger(days)||days<0||(!(kind in spans)&&kind!=='month')||(kind in spans&&days!==spans[kind]))throw Error('统计区间与时间入口不一致');
        if(kind==='month'&&(start.slice(0,7)!==end.slice(0,7)||!start.endsWith('-01')||new Date(Date.parse(end)+86400000).getUTCDate()!==1))throw Error('月统计必须为完整月份');
        const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
        if(end>today||(kind!=='today'&&end===today))throw Error('统计周期尚未结束');
        if(kind==='today'&&end!==today)throw Error('实时统计日已变化 请重新开始实时采集');
        url.searchParams.set('dateRange',dateRange);
      }
      if (categoryId != null) {
        const category = this.accountCatalog.get(String(categoryId)) || (c.checkpointCategory?.id === String(categoryId) ? c.checkpointCategory : null);
        const key = ['cateId','categoryId'].find(k => url.searchParams.has(k));
        if (!category || !key || !/^[1-9][0-9]{0,23}$/.test(String(categoryId))) throw Error('类目尚未从平台识别 请打开平台类目选择器后重新识别');
        url.searchParams.set(key,String(categoryId));
        for (const name of ['cateName','categoryName']) if(url.searchParams.has(name))url.searchParams.set(name,category.name);
      }
      const selectedCategory=url.searchParams.get('cateId')??url.searchParams.get('categoryId');
      if(selectedCategory!=null&&!/^[1-9][0-9]{0,23}$/.test(selectedCategory))throw Error('类目编号无效 请重新识别并选择类目');
      const csrfCookie=document.cookie.split(';').map(s=>s.trim()).find(s=>s.startsWith('_tb_token_='));
      if(csrfCookie){const token=csrfCookie.slice('_tb_token_='.length);for(const k of ['token','_tb_token_'])if(url.searchParams.has(k))url.searchParams.set(k,token);}
      if (!c.pageKey && page > 1) throw Error('未识别到分页参数 请在原页面翻页后重新识别');
      if (c.pageKey) {
        // pageIndex is not automatically assumed to be zero-based.
        // The capture must have shown page 1 or 2; infer index only for explicit pageIndex=0.
        url.searchParams.set(c.pageKey, String(c.pageBase === 0 ? page - 1 : page));
      }
      if (url.searchParams.has('_')) url.searchParams.set('_', String(Date.now()));
      const response = await originalFetch.call(window, url.href, { credentials: 'include', signal: AbortSignal.timeout(30000) });
      if (verificationMarker.test(new URL(response.url).pathname) || response.status === 429)
        throw Error('平台要求验证或限制访问 已保留断点 请在原榜单完成平台提示后继续');
      if (response.status === 401 || /login/i.test(new URL(response.url).pathname)) throw Error('平台要求重新登录 请在生意参谋完成登录');
      if (new URL(response.url).origin !== location.origin) throw Error('平台重定向了请求 请在生意参谋检查当前页面提示');
      const text = await response.text();
      let body;
      try { body = JSON.parse(text); } catch (_) {
        if(/人机验证|安全验证|访问验证|滑块|验证码|操作过于频繁|异常请求|风控/.test(text))throw Error('平台要求验证 已停止 请在生意参谋处理后重试');
        throw Error(response.status===403?'平台拒绝访问（403） 未提供明确原因 请检查登录或更换日期重试':'平台未返回榜单数据 请在原页面查看提示后重试');
      }
      if (requiresVerification(body))
        throw Error('平台要求验证或限制访问 已保留断点 请在原榜单完成平台提示后继续');
      if (!response.ok || body.success === false || (body.code != null && !['0', '200'].includes(String(body.code)))) throw Error(explainedFailure(body)||'平台拒绝此次查询 未提供明确原因 请更换日期或稍后重试');
      const rows = c.rowsPath.reduce((o, k) => o?.[k], body);
      if (!Array.isArray(rows) || rows.some(r => !rowOf(kindOf(url))(r))) {
        this.observations = [...this.observations.filter(o => o.path !== c.path), {
          path:c.path, page, http_status:response.status, code:typeof body?.code === 'number' ? body.code : undefined,
          keys:Object.keys(body ?? {}).slice(0, 12), shape:shape(body?.data),
          expected_rows:Array.isArray(rows) ? rows.length : typeof rows,
          invalid_rows:Array.isArray(rows) ? rows.flatMap((row,index) => rowOf(kindOf(url))(row) ? [] : [{index,shape:shape(row)}]) : []
        }].slice(-25);
        throw Error(explainedFailure(body)||'平台未返回正常榜单 已保留断点 请在生意参谋检查同类目和日期的榜单');
      }
      const total = totalOf(body, c.rowsPath);
      if(page===1&&dateRange&&this.accountCaptures.includes(c))remember(url.href,body);
      let hasMore = null;
      for (const parent of [body, body.data]) if (typeof parent?.hasMore === 'boolean') hasMore = parent.hasMore;
      return { rows, total, has_more: hasMore, page_key: c.pageKey, applied_category_id:url.searchParams.get('cateId')||url.searchParams.get('categoryId'), applied_date_range:url.searchParams.get('dateRange'), entity_type:kindOf(url) };
    },
  };
  window.fetch = async function(input, init) {
    const requestOwner=accountUid() || state.ownerUid;
    const generation=state.generation;
    const response = await originalFetch.apply(this, arguments);
    const method = init?.method || (input instanceof Request ? input.method : 'GET');
    if (method.toUpperCase() === 'GET') {
      try {
        const u = new URL(input instanceof Request ? input.url : input, location.href);
        if (u.origin === location.origin && (/^\/(mc|market)\//.test(u.pathname) || /cate|category/i.test(u.pathname))) response.clone().json().then(body => remember(u.href, body, requestOwner,false,generation)).catch(() => {});
      } catch (_) {}
    }
    return response;
  };
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    this.__marketOwner=accountUid() || state.ownerUid;
    this.__marketGeneration=state.generation;
    this.__marketRead = String(method).toUpperCase() === 'GET' ? String(url) : null;
    return xhrOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function() {
    if (this.__marketRead) this.addEventListener('load', () => {
      try {
        if (this.status === 200) remember(this.__marketRead, this.responseType === 'json' ? this.response : JSON.parse(this.responseText),this.__marketOwner,false,this.__marketGeneration);
      } catch (_) {}
    }, { once: true });
    return xhrSend.apply(this, arguments);
  };
})();
