import {test,expect} from '@playwright/test';

test('manual account selection resets stale scope and separates task history and exports',async({page})=>{
 const ids={A:'a'.repeat(64),B:'b'.repeat(64)};
 const profiles:any={A:{id:'source-A',entity_type:'item',params:{cateId:'1',cateName:'甲类目',dateType:'day',dateRange:'2026-12-13|2026-12-13'},account_id:ids.A,account_label:'店铺甲'},B:{id:'source-B',entity_type:'item',params:{cateId:'2',cateName:'乙类目',dateType:'day',dateRange:'2026-12-13|2026-12-13'},account_id:ids.B,account_label:'店铺乙'}};
 const tasks=Object.entries(profiles).map(([key,p]:any)=>({id:key.repeat(32),status:'completed',profile:p,created_at:'2026-12-14T00:00:00Z',updated_at:'2026-12-14T00:00:00Z',count:1,pages:1,total:1,message:'完成',missing:[]}));
 let actual:'A'|'B'='A', scope:'A'|'B'='A';let mismatch=false,exported='';
 const connection=()=>({ok:!mismatch,status:mismatch?'offline':'ready',account_id:ids[actual],account_label:profiles[actual].account_label,message:mismatch?'Chrome当前登录账号与所选账号不同 请先手动登录再识别':'已识别',profiles:mismatch?[]:[profiles[scope]],categories:mismatch?[]:[{id:scope==='A'?'1':'2',name:scope==='A'?'甲类目':'乙类目'}]});
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url());const path=url.pathname;let value:any={};
  if(path==='/api/session')value={token:'test'};
  else if(path==='/api/accounts')value={accounts:[{id:ids.A,label:'店铺甲'},{id:ids.B,label:'店铺乙'}]};
  else if(path==='/api/connection')value=connection();
  else if(path==='/api/connection/check'){const expected=route.request().postDataJSON()?.account_id;mismatch=!!expected&&expected!==ids[actual];scope=actual;value=connection();}
  else if(path==='/api/tasks')value={tasks:url.searchParams.has('account_id')?tasks.filter(t=>t.profile.account_id===url.searchParams.get('account_id')):tasks};
  else if(path==='/api/periods')value={periods:[{mode:'day',label:'日',available:true,min_anchor:null,max_anchor:'2026-12-13',anchor_date:'2026-12-13'}]};
  else if(path.endsWith('/items'))value={items:[],total:0};
  else if(path.endsWith('/export')){exported=path;await route.fulfill({headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename=account.xlsx'},body:'excel'});return;}
  await route.fulfill({json:value});
 });
 await page.goto('/');await page.getByLabel('类目',{exact:true}).selectOption('1');
 await page.getByLabel('采集账号',{exact:true}).selectOption(ids.B);
 await expect(page.getByText('Chrome当前登录账号与所选账号不同 请先手动登录再识别')).toBeVisible();
 await expect(page.getByRole('button',{name:'开始采集',exact:true})).toBeDisabled();
 actual='B';await page.getByRole('button',{name:'识别榜单',exact:true}).click();
 await expect(page.getByLabel('类目',{exact:true})).toHaveValue('');
 await expect(page.getByLabel('类目',{exact:true}).getByRole('option',{name:'甲类目',exact:true})).toHaveCount(0);
 await expect(page.getByText('当前已识别 店铺乙',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'采集记录',exact:true}).click();
 await expect(page.getByText('店铺乙 · 商品榜 · 乙类目',{exact:true})).toBeVisible();
 await expect(page.getByText('店铺甲 · 商品榜 · 甲类目',{exact:true})).toHaveCount(0);
 await page.getByLabel('记录所属账号').selectOption(ids.A);
 await expect(page.getByText('店铺甲 · 商品榜 · 甲类目',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'预览',exact:true}).click();
 await expect(page.getByText('店铺甲 · 甲类目',{exact:false}).first()).toBeVisible();
 await page.getByRole('button',{name:'导出 Excel',exact:true}).click();await expect.poll(()=>exported).toBe('/api/tasks/'+tasks[0].id+'/export');
 await page.screenshot({path:'../.impeccable/review/v040-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.waitForFunction(()=>document.documentElement.scrollWidth<=window.innerWidth);
 await page.screenshot({path:'../.impeccable/review/v040-mobile.png',fullPage:true});
});
