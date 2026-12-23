// Browser-side commands for the local market workbench. No arbitrary JS or URL input.
async function handleMarket(job) {
  if (!['inspect', 'page', 'reset'].includes(job.market?.op) || job.launch !== 'https://sycm.taobao.com/robots.txt') {
    return { id: job.id, error: '市场榜单操作无效' };
  }
  const who = await loginNow();
  if (!who.uid) return { id: job.id, error: '请先在 Chrome 登录生意参谋', who };
  try {
    const accountId=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(who.uid))))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(job.market.account_id && job.market.account_id!==accountId)throw Error('账号发生变化 已停止 请重新识别当前账号');
    const workspaceId = [...new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode('market-account:' + accountId)))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const discoveryEntity = (!job.market.expected_workspace || job.market.expected_workspace === workspaceId)
      && ['item','shop'].includes(job.market.discover_entity) ? job.market.discover_entity : '';
    let discovered = false;
    let periodIssues = {};
    const tabs = await chrome.tabs.query({ url: 'https://sycm.taobao.com/*' });
    const cacheKey='market_profiles_v4:'+who.uid;
    const categoryKey='market_categories_v4:'+who.uid;
    if (job.market.op === 'reset') {
      if (job.market.expected_workspace !== workspaceId) throw Error('Chrome 当前账号已变化 请重新识别账号后重置');
      for (const tab of tabs) {
        if (tab.url?.endsWith('/robots.txt')) continue;
        const target = {tabId:tab.id};
        await chrome.scripting.executeScript({target,world:'MAIN',files:['market-observer.js']});
        await chrome.scripting.executeScript({target,world:'MAIN',args:[String(who.uid)],
          func: uid => window.__sycmMarket?.resetAccount?.(uid)});
      }
      await chrome.storage.local.remove([cacheKey, categoryKey]);
      const after = await loginNow();
      return {id: job.id, who, ...(who.uid !== after.uid ? {whoAfter:after} : {}), market: {
        profiles: [], categories: [], message: '已重置当前账号的榜单识别 请刷新生意参谋榜单并翻一页 再点击识别榜单'
      }};
    }
    const saved=(await chrome.storage.local.get(cacheKey))[cacheKey]||[];
    const savedCategories=(await chrome.storage.local.get(categoryKey))[categoryKey]||[];
    const categories=new Map(savedCategories.filter(c=>c.account_scope===accountId&&c.schema_version===2&&/^[1-9][0-9]{0,23}$/.test(c.id)).map(c=>[c.id,c]));
    const results = [];
    const diagnostics = [];
    const isRanking = tab => tab.url && new URL(tab.url).pathname === '/mc/free/market_rank';
    const rankedTabs = [...tabs].sort((a, b) => Number(!!isRanking(b)) - Number(!!isRanking(a)) || Number(!!b.active) - Number(!!a.active));
    for (const tab of rankedTabs) {
      if (tab.url?.endsWith('/robots.txt')) continue;
      await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',files:['market-observer.js']});
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: 'MAIN', args: [job.market,saved,savedCategories,String(who.uid),accountId,discovered ? '' : discoveryEntity],
        func: async (command,cached,cachedCategories,accountUid,accountScope,discoverEntity) => {
          const source = window.__sycmMarket;
          source?.bindAccount?.(accountUid,accountScope);
          if(source?.restore)source.restore(cached);
          if(source?.restoreCategories)source.restoreCategories(cachedCategories);
          const diag = {page:location.origin+location.pathname,observer:!!source,observer_version:source?.version,requests:performance.getEntriesByType('resource').map(x=>{try{return new URL(x.name)}catch{return null}}).filter(u=>u&&u.origin===location.origin&&/json|rank|market/.test(u.pathname)).slice(-25).map(u=>u.pathname),observations:source?.observations||[]};
          if (!source) return { profiles: [], diagnostic:diag };
          if (command.op === 'inspect') {
            await source.refreshCategories?.();
            const issues = discoverEntity ? await source.discoverPeriods?.(discoverEntity) : null;
            return { profiles: source.inspect(), categories:source.categoryOptions?.()||[], diagnostic:diag, issues };
          }
          let capture = source.accountCaptures.find(c => c.id === command.capture_id && c.signature === command.signature)
            || source.accountCaptures.find(c => c.signature === command.signature);
          const checkpoint = command.checkpoint_source;
          if (location.pathname === '/mc/free/market_rank' && command.account_id === accountScope &&
              checkpoint?.id === command.capture_id && checkpoint.signature === command.signature) {
            const restored = source.restoreCheckpoint(checkpoint, command.date_range, command.category_id);
            if (restored) capture = restored;
          }
          if (!capture) return null;
          try { return await source.page(capture.id, command.page, command.signature,command.date_range,command.category_id, capture); }
          catch (error) { return { error: error.message }; }
        },
      });
      if (job.market.op === 'page' && result?.result) {
        if (result.result.error) throw Error(result.result.error);
        const after = await loginNow();
        return { id: job.id, market: result.result, who, ...(who.uid !== after.uid ? { whoAfter: after } : {}) };
      }
      if (result?.result?.profiles) results.push(...result.result.profiles.filter(p => p.account_scope === accountId));
      const issues = result?.result?.issues;
      if (issues && !discovered) {
        if (!periodIssues.source || !issues.source) periodIssues = issues;
        discovered = !issues.source;
      }
      for(const c of result?.result?.categories||[]) if(c.account_scope===accountId)categories.set(c.id,c);
      if (result?.result?.diagnostic) diagnostics.push(result.result.diagnostic);
    }
    if (job.market.op === 'page') throw Error('未找到原市场榜单页面 请保持标签页打开并重新识别');
    if (discoveryEntity && !rankedTabs.some(isRanking) && !results.some(p => p.entity_type === discoveryEntity)) {
      periodIssues = {source:'已识别登录账号 但当前 Chrome 个人资料没有打开市场排行标签页'};
    }
    const after = await loginNow();
    if(who.uid===after.uid){
      // Only metadata from inspect is persisted. No body, request URL or token value.
      const merged=new Map(saved.map(p=>[p.signature,p]));
      for(const p of results){const {category_options,category_loading,...metadata}=p;merged.set(p.signature,metadata);}
      await chrome.storage.local.set({[cacheKey]:[...merged.values()].slice(-128),[categoryKey]:[...categories.values()].slice(-5000)});
    }
    return {
      id: job.id, who, ...(who.uid !== after.uid ? { whoAfter: after } : {}),
      market: { profiles: results, period_issues:periodIssues, categories:[...categories.values()], diagnostics, page_open: tabs.some(t => !t.url?.endsWith('/robots.txt')),
        message: Object.keys(periodIssues).length ? Object.values(periodIssues)[0] : results.length ? '已识别市场榜单请求 可开始采集' : '取数桥已连接 请刷新市场排行页面并翻页一次 然后重新识别' },
    };
  } catch (error) {
    return { id: job.id, who, error: String(error.message || '市场榜单读取失败') };
  }
}
