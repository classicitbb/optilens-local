const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const test=require("node:test");
const ext=fs.readFileSync("extensions/beswift-co-beta/background.js","utf8");
const start=ext.slice(ext.indexOf("async function startJob("),ext.indexOf("function certificateStartUrl("));
const transport=ext.slice(ext.indexOf("function sendToTabAllowingNavigation("),ext.indexOf("function waitForTabState("));
const guards=ext.slice(ext.indexOf("function isSsoUrl("),ext.indexOf("function chromeTab("));
function runScenario(kind) {
  const calls=[];
  const sso="https://sso.training.beswift.gov.bb/";
  const app="https://training.beswift.gov.bb/";
  let url=app;
  const runtime={};
  const scope={
    chrome:{runtime,tabs:{
      create:async()=>({id:42}),sendMessage:(_,msg,reply)=>{
        calls.push(msg.type);
        if(msg.type==="clickSignIn"){
          if(kind==="already"){reply({ok:true,alreadySignedIn:true});return;}
          if(kind==="unrelated"){reply({ok:false,error:"Sign-in button missing"});return;}
          if(kind==="redirect")url=sso;
          if(kind==="wrong-sso")url="https://sso.training.beswift.gov.bb.example.invalid/";
          runtime.lastError={message:"A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"};
          try{reply();}finally{delete runtime.lastError;}
        }else {url=app;reply({ok:true});}
      }
    }},
    String, fetch:async()=>({ok:true,json:async()=>({job:{automationJobId:"test"},portal:{url:app},payload:{}})}),
    tabJobs:new Map(),certificateStartUrl:()=>app,settle:async()=>{},chromeTab:async()=>({url}),
    waitForTabState:async(_,predicate)=>{if(!predicate(url))throw Error("Timed out waiting for the expected sign-in page");},
    sendToTab:async(_,msg)=>{calls.push(msg.type);},
    reportJobError:async()=>calls.push("error"),
  };
  const fn=vm.runInNewContext(transport+"\n"+guards+"\n"+start+"\nstartJob",scope);
  return {calls, result:fn("http://localhost:8080","test-code")};
}
test("normal SSO navigation survives the exact closed-reply error",async()=>{const x=runScenario("redirect");await x.result;assert.deepEqual(x.calls,["clickSignIn","fillLogin","fillBeswiftCo"]);});
test("closed reply without SSO never sends credentials or starts fill",async()=>{const x=runScenario("missing");await assert.rejects(x.result,/Timed out/);assert.deepEqual(x.calls,["clickSignIn","error"]);});
test("a real sign-in error is not swallowed",async()=>{const x=runScenario("unrelated");await assert.rejects(x.result,/Sign-in button missing/);assert.deepEqual(x.calls,["clickSignIn","error"]);});
test("already signed in skips credentials",async()=>{const x=runScenario("already");await x.result;assert.deepEqual(x.calls,["clickSignIn","fillBeswiftCo"]);});

test("a lookalike SSO hostname never receives credentials",async()=>{const x=runScenario("wrong-sso");await assert.rejects(x.result,/Timed out/);assert.deepEqual(x.calls,["clickSignIn","error"]);});
