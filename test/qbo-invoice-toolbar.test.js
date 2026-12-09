const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const root = path.resolve(__dirname, "..", "public");
const entry = p => fs.readFileSync(path.join(root,p), "utf8");
const script = entry("qbo-invoices.js");
const runner = process.env.OPTILENS_PLAYWRIGHT_PATH;
const endpoint = "/api/automation/qbo-invoices";
const ready = Array.from({length:40}, (_,i) => ({sourceInvoiceId:String(95000+i), customer:i<10?"Example West":"Example East", account:"DEMO", memo:"Test memo", tracking:"", invoiceDate:"2026-12-08", total:100+i, segment:"Local", taxCode:"Exempt", lane:"ready", holds:[]}));
const exception = { ...ready[0], sourceInvoiceId:"96000", lane:"exception", memo:"Sample memo: "+("LongUnbrokenMemo".repeat(45)), shipVia:"LongCourierReference".repeat(40), error:"Already in QuickBooks", advice:{kind:"customer", action:"Review existing match"} };
const all = [...ready, exception];

test("toolbar release is cache-busted and keeps the existing invoice exception guard", () => {
  assert.match(entry("automation.html"), /qbo-invoices\.css\?v=invoice-wrap-20261209/);
  assert.match(entry("automation.html"), /qbo-invoices\.js\?v=invoice-toolbar-20261209/);
  assert.match(script, /window\.confirm\("Link existing " \+ kind/);
  assert.match(script, /await postJson\(path, \{ proof: check\.proof \}\)/);
  assert.match(script, /const BATCH_LIMIT = 25/);
});

test("Edge: approved layout, filtered selection cap, confirmation, and read-only inline comparison", {skip: !runner, timeout: 60000}, async () => {
  const { chromium } = require(runner);
  const browser = await chromium.launch({ channel:"msedge", headless:true });
  const page = await browser.newPage({viewport:{width:1366,height:850}});
  const calls=[];
  const errors=[];
  const responses={"text/css":".css","text/javascript":".js","image/svg+xml":".svg"};
  page.on("pageerror", error=>errors.push(error.message));
  const lanes=Object.fromEntries(["ready","attention","exception","new","posted"].map(lane=>[lane,{count:all.filter(r=>r.lane===lane).length,total:all.filter(r=>r.lane===lane).reduce((n,r)=>n+r.total,0)}]));
  const compare=ready.slice(0,3).map((r,i)=>({docNumber:r.sourceInvoiceId,customer:r.customer,invoiceDate:r.invoiceDate,innovationsTotal:r.total,qboTotal:i?0:r.total,difference:i?r.total:0,state:i?"missing":"matched",note:"",origin:null}));
  const html=entry("automation.html").replace(/<script src="([^"]+)"[^>]*><\/script>/g,(m,url)=>url.startsWith("/qbo-invoices.js?")?m:"");
  try {
    await page.route("**/*", async route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin!=="http://invoice-test.invalid")return route.abort();
      if(url.pathname==="/automation.html")return route.fulfill({contentType:"text/html",body:html});
      if(url.pathname.startsWith(endpoint)){
        calls.push({path:url.pathname,method:req.method(),body:req.postDataJSON()});
        const suffix=url.pathname.slice(endpoint.length);
        if(suffix==="/review")return route.fulfill({json:{rows:all,summary:{lanes},canPost:true,canManage:true,autoPost:false}});
        if(suffix==="/fix-options")return route.fulfill({json:{customers:[],taxCodes:[]}});
        if(suffix==="/reconcile")return route.fulfill({json:{rows:compare,from:"2026-11-01",checkedAt:"2026-12-09T12:00:00Z",summary:{innovationsTotal:300,quickbooksTotal:100}}});
        if(suffix==="/approve-batch")return route.fulfill({status:403,json:{error:"Fixture prohibits live posting"}});
        return route.fulfill({status:404,json:{error:"Unconfigured fixture endpoint"}});
      }
      const rel=url.pathname.slice(1), ext=path.extname(rel);
      const mime=Object.keys(responses).find(k=>responses[k]===ext);
      if(mime && fs.existsSync(path.join(root,rel)))return route.fulfill({contentType:mime,body:entry(rel)});
      return route.fulfill({status:404,body:"Offline fixture"});
    });
    await page.goto("http://invoice-test.invalid/automation.html");
    const strip=page.getByRole("group",{name:"Invoice filters and actions"});
    await strip.locator('[data-lane="exception"]').click();
    assert.equal(await page.getByRole("button",{name:"Review existing invoice"}).count(),1,"#155 remains in the real markup");
    const facts=page.locator(".qbo-detail .qbo-facts").first();
    await facts.waitFor();
    for (const width of [1366,390,320]) {
      await page.setViewportSize({width,height:850});
      const measured=await facts.evaluate(el => [...el.querySelectorAll("dd")].map(field => ({width:field.clientWidth,scroll:field.scrollWidth})));
      assert.ok(measured.every(field=>field.scroll<=field.width+1),"expanded invoice fields fit at "+width+": "+JSON.stringify(measured));
      assert.equal(await facts.locator(".qbo-fact-wide dd").evaluate(el=>getComputedStyle(el).whiteSpace),"pre-wrap");
    }
    await page.setViewportSize({width:1366,height:850});
    await strip.locator('[data-lane="ready"]').click();
    const post=strip.locator('[data-action="post-selected"]');
    await post.waitFor();
    assert.equal(await post.evaluate(el=>el.parentElement.previousElementSibling.dataset.lane),"ready");
    assert.equal(await post.isDisabled(),true);
    const readyBox=await strip.locator('[data-lane="ready"]').boundingBox(), postBox=await post.boundingBox();
    assert.ok(Math.abs(readyBox.y + readyBox.height/2 - postBox.y - postBox.height/2)<4,"desktop action remains on the Ready to post line: "+JSON.stringify({readyBox,postBox}));
    const search=page.getByRole("searchbox",{name:"Find an invoice"});
    await search.fill("Example West");
    await strip.getByRole("button",{name:"Select next 10"}).click();
    await search.fill("Example East");
    await strip.getByRole("button",{name:"Select next 15"}).click();
    assert.equal(await strip.locator('[data-action="select-batch"]').count(),0,"never more than 25 total");
    assert.match(await post.textContent(),/25/);
    await post.click();
    assert.match(await post.textContent(),/Confirm: post 25/);
    assert.equal(calls.filter(x=>x.method==="POST").length,0,"no posting until explicit second click");
    const request=page.waitForRequest(req=>req.url().endsWith("/approve-batch"));
    await post.click(); await request;
    const attempt=calls.find(x=>x.path.endsWith("/approve-batch"));
    assert.equal(attempt.body.sourceInvoiceIds.length,25);
    assert.equal(new Set(attempt.body.sourceInvoiceIds).size,25);
    await page.getByText("Fixture prohibits live posting").waitFor();
    await search.fill("");
    await page.getByRole("button",{name:"Compare with QuickBooks"}).click();
    const refresh=strip.getByRole("button",{name:"Refresh from QuickBooks"});
    await refresh.waitFor();
    const back=strip.getByRole("button",{name:"Back to invoices"});
    const compareBox=await back.boundingBox(), refreshBox=await refresh.boundingBox();
    assert.ok(Math.abs(refreshBox.y+refreshBox.height/2-compareBox.y-compareBox.height/2)<4, "refresh stays inline: "+JSON.stringify({compareBox,refreshBox}));
    assert.equal(await post.count(),0);
    const read=page.waitForRequest(req=>req.url().endsWith("/reconcile"));
    await refresh.click(); assert.equal((await read).method(),"GET");
    await page.locator("#qboInvoiceWorkspace").getByText(/Every invoice.*Read-only/).waitFor();
    for(const width of [390,320]) {
      await page.setViewportSize({width,height:844});
      const sizes=await strip.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));
      assert.ok(sizes.scroll<=sizes.width+1,"comparison strip has no overflow at "+width);
      assert.ok((await refresh.boundingBox()).height>=36,"touch comparison button remains tall enough");
      await back.click();
      const bounds=await strip.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));
      assert.ok(bounds.scroll<=bounds.width+1,"invoice strip has no overflow at "+width);
      await page.getByRole("button",{name:"Compare with QuickBooks"}).click(); await refresh.waitFor();
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});