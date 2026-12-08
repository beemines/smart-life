import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync, existsSync} from 'node:fs';
import {compile} from '@vue/compiler-dom';
const file = new URL('../frontend/js/checkout.js',import.meta.url);
function runtime(globals={}){ let id=0;const c={window:{},Date,console,crypto:{randomUUID:()=> 'request-'+(++id)},...globals};vm.createContext(c);vm.runInContext(existsSync(file)?readFileSync(file,'utf8'):'',c);assert.equal(typeof c.window.createCheckout,'function','missing checkout behavior');return c; }
function client(api,errors=[]){return runtime().window.createCheckout(api,e=>errors.push(e));}
const bill={id:'9007199254740999',shopId:'1',state:'CONFIRMED',total:18000,excluded:2000,canQuote:true,canPay:true,canCancel:true,quote:{token:'server-token',expiresAt:'2099-01-01T00:00:00Z',calculation:{payable:8000}}};
test('money rejects sub-cent, negatives, exponents and overflow before creation',async()=>{let posts=0;const c=client({post:async()=>{posts++;return {data:bill};}});for(const value of ['1.001','-1','1e2','1000000.01','0',''])await c.create('1',value,'0');assert.equal(posts,0);await c.create('9007199254740999','180.00','20');assert.equal(posts,1);assert.equal(c.detail.id,'9007199254740999');});
test('lost creation response retries the same key and exact cent payload',async()=>{const calls=[];const c=client({post:async(p,b)=>{calls.push({...b});if(calls.length===1)throw 'timeout';return {data:bill};}});await c.create('1','180','20');await c.create('1','180','20');assert.equal(calls[0].requestKey,calls[1].requestKey);assert.equal(calls[1].total,18000);assert.equal(calls[1].excluded,2000);});
test('late quote cannot overwrite newer selection or bill',async()=>{const pending=[];const c=client({post:()=>new Promise(r=>pending.push(r))});c.detail={...bill};const first=c.quote();c.toggleVoucher({id:'22',eligible:true},true);const second=c.quote();pending[1]({data:{...bill,quote:{token:'new'}}});await second;pending[0]({data:{...bill,quote:{token:'old'}}});await first;assert.equal(c.detail.quote.token,'new');assert.equal(c.quoting,false);});
test('selection change invalidates in-flight quote and clears payable authority',async()=>{let resolve;const c=client({post:()=>new Promise(r=>resolve=r)});c.detail={...bill};const pending=c.quote();c.selectionChanged();resolve({data:bill});await pending;assert.equal(c.detail.quote,null);});
test('pay sends only the current quote token and duplicate click is guarded',async()=>{let resolve;const calls=[];const c=client({post:(p,b)=>{calls.push({p,b});return new Promise(r=>resolve=r);},get:async()=>({data:{items:[],hasMore:false}})});c.detail={...bill};const pending=c.action('pay');await c.action('pay');assert.equal(calls.length,1);assert.equal(calls[0].p,'/checkout/bills/9007199254740999/pay');assert.deepEqual(JSON.parse(JSON.stringify(calls[0].b)),{token:'server-token'});resolve({data:{...bill,state:'PAID',canPay:false}});await pending;assert.equal(c.detail.state,'PAID');assert.equal(c.busy,false);});
test('payment errors never invent success and refresh authoritative state',async()=>{const errors=[];const c=client({post:async()=>{throw 'timeout';},get:async p=>({data:p.endsWith('/bills')?{items:[],hasMore:false}:{...bill,quote:null}})},errors);c.detail={...bill};await c.action('pay');assert.equal(c.detail.state,'CONFIRMED');assert.equal(c.detail.quote,null);assert.equal(errors[0],'timeout');});
test('expired quote cannot be paid',async()=>{let posts=0;const c=client({post:async()=>{posts++;}});c.detail={...bill,quote:{...bill.quote,expiresAt:'2000-01-01T00:00:00Z'}};await c.action('pay');assert.equal(posts,0);});
test('late lookup never reveals previous bill after close',async()=>{let resolve;const c=client({get:()=>new Promise(r=>resolve=r)});const pending=c.open('9007199254740999',true);c.close();resolve({data:bill});await pending;assert.equal(c.detail,null);assert.equal(c.detailOpen,false);});
test('list discards stale cursor request and keeps long string ids',async()=>{const pending=[];const c=client({get:(p,cfg)=>new Promise(r=>pending.push({r,cfg}))});const a=c.load(true),b=c.load(true);pending[1].r({data:{items:[bill],nextId:bill.id,nextTime:'time',hasMore:true}});await b;pending[0].r({data:{items:[{id:'old'}],hasMore:false}});await a;assert.equal(c.items[0].id,bill.id);const d=c.load(false);assert.equal(pending[2].cfg.params.beforeId,bill.id);pending[2].r({data:{items:[],hasMore:false}});await d;});
test('checkout component templates compile using production Vue compiler',()=>{const c=runtime();for(const component of [c.window.SmartLifeCheckoutPanel,c.window.SmartLifeBillCreate])compile(component.template,{onError(e){throw e;}});});
test('opening a bill clears a prior quote until displayed selections are explicitly quoted',async()=>{const c=client({get:async p=>({data:p.endsWith('/options')?{vouchers:[],merchants:[],platforms:[]}:structuredClone(bill)})});await c.open(bill.id,false);assert.equal(c.detail.quote,null);assert.equal(c.voucherIds.length,0);});
test('merchant confirmation validates cents and reversal sends reason without arbitrary fields',async()=>{const calls=[];const c=client({post:async(p,b)=>{calls.push({p,b});return {data:{...bill,canReverse:true}};},get:async()=>({data:{items:[],hasMore:false}})});c.detail={...bill,canConfirm:true};c.merchantDetail=true;await c.action('confirm',{total:'180.01',excluded:'20'});assert.deepEqual(JSON.parse(JSON.stringify(calls[0].b)),{total:18001,excluded:2000});assert.equal(calls[0].p,'/checkout/merchant/bills/9007199254740999/confirm');await c.action('reverse',{reason:'  重复记账 ',amount:123});assert.deepEqual(JSON.parse(JSON.stringify(calls[1].b)),{reason:'重复记账'});});
test('paid voucher explanation shows no invented full-reduction and explicitly states stacking',()=>{const component=runtime().window.SmartLifeCheckoutPanel;const text=component.methods.ruleText.call(component.methods,{price:8000,face:10000,threshold:12000,stackMerchant:true,stackPlatform:false});assert.ok(!text.includes('减'));assert.ok(text.includes('120.00'));assert.ok(text.includes('平台：否'));});
test('full reduction rule creation clears a discount cap after switching rule kind',async()=>{const c=runtime();let body;c.axios={post:async(p,b)=>{body=b;return {data:{id:'1'}};}};const component=c.window.SmartLifeCheckoutPanel;const instance={...component.methods,ruleBusy:false,ruleShop:'9007199254740999',rule:{title:'满减',scope:'MERCHANT',kind:'FULL_REDUCTION',threshold:'150',reduction:'20',cap:'12.34',priority:'0',payableBps:'9000',beginTime:'2026-11-15T12:00',endTime:'2027-11-15T12:00'},$message:{success(){},error(e){throw Error(e);}},loadRules:async()=>{}};await component.methods.saveRule.call(instance);assert.equal(body.payableBps,0);assert.equal(body.cap,0);assert.equal(body.threshold,15000);assert.equal(body.reduction,2000);assert.equal(body.shopId,'9007199254740999');assert.ok(body.beginTime.endsWith('Z'));});
test('voucher pagination uses exact cursor and appends without replacing selection, quote or free options',async()=>{let resolve;const calls=[];const c=client({get:(path,config)=>{calls.push({path,config});return new Promise(r=>resolve=r);}});c.detail=structuredClone(bill);c.options={vouchers:[{id:'9007199254740998',title:'current'}],merchants:[{id:'30'}],platforms:[{id:'40'}],hasMoreVouchers:true,nextVoucherId:'9007199254740998'};c.toggleVoucher(c.options.vouchers[0],true);c.detail.quote=structuredClone(bill.quote);const pending=c.loadMoreVouchers();await c.loadMoreVouchers();assert.equal(calls.length,1);assert.equal(calls[0].config.params.beforeVoucherId,'9007199254740998');resolve({data:{vouchers:[{id:'9007199254740998',title:'duplicate'},{id:'9007199254740997',title:'older'}],merchants:[],platforms:[],hasMoreVouchers:false,nextVoucherId:null}});await pending;assert.deepEqual(Array.from(c.options.vouchers,v=>v.id),['9007199254740998','9007199254740997']);assert.equal(c.options.merchants[0].id,'30');assert.equal(c.options.platforms[0].id,'40');assert.deepEqual(Array.from(c.voucherIds),['9007199254740998']);assert.equal(c.detail.quote.token,'server-token');assert.equal(c.options.hasMoreVouchers,false);assert.equal(c.voucherLoading,false);});
test('late voucher page after closing detail cannot mutate a different bill',async()=>{let resolve;const c=client({get:()=>new Promise(r=>resolve=r)});c.detail=structuredClone(bill);c.options={vouchers:[],merchants:[],platforms:[],hasMoreVouchers:true,nextVoucherId:'9007199254740998'};assert.equal(typeof c.loadMoreVouchers,'function');const pending=c.loadMoreVouchers();c.close();c.detail={...bill,id:'9007199254740991'};c.options={vouchers:[{id:'new-bill-voucher'}],merchants:[],platforms:[]};resolve({data:{vouchers:[{id:'old-bill-voucher'}],hasMoreVouchers:false}});await pending;assert.equal(c.options.vouchers[0].id,'new-bill-voucher');assert.equal(c.voucherLoading,false);});
test('failed voucher page preserves cursor and candidates for retry',async()=>{const errors=[];const c=client({get:async()=>{throw 'page timeout';}},errors);c.detail=structuredClone(bill);c.options={vouchers:[{id:'1'}],hasMoreVouchers:true,nextVoucherId:'9007199254740998'};assert.equal(typeof c.loadMoreVouchers,'function');await c.loadMoreVouchers();assert.equal(c.options.nextVoucherId,'9007199254740998');assert.equal(c.options.vouchers[0].id,'1');assert.equal(c.voucherLoading,false);assert.deepEqual(errors,['page timeout']);});

const exactIds=['9007199254740993','9007199254740994','9007199254740995','9007199254740996','9007199254740997'];
const candidate=(id,eligible=true)=>({id,title:'到店代金券',eligible,face:1800,price:1500,threshold:2000,stackMerchant:true,stackPlatform:true});
const plain=x=>JSON.parse(JSON.stringify(x));
test('quote keeps only explicitly selected eligible coupons, capped at three exact string IDs',async()=>{
  const calls=[],c=client({post:async(path,body)=>{calls.push({path,body:plain(body)});return {data:structuredClone(bill)};}});
  c.detail=structuredClone(bill);
  await c.quote();
  assert.deepEqual(calls[0].body,{voucherIds:[],automatic:true,merchantId:null,platformId:null});
  const [one,two,three,four,ineligible]=exactIds.map((id,i)=>candidate(id,i<4));
  for(const v of [one,two,two,three,four,ineligible,candidate(22)])c.toggleVoucher(v,true);
  assert.equal(c.detail.quote,null);
  await c.quote();
  assert.deepEqual(calls[1],{path:'/checkout/bills/9007199254740999/quote',body:{voucherIds:exactIds.slice(0,3),automatic:true,merchantId:null,platformId:null}});
  c.toggleVoucher(two,false);c.toggleVoucher(four,true);c.automatic=false;c.merchantId='12';c.platformId='13';
  await c.quote();
  assert.deepEqual(calls[2].body,{voucherIds:[one.id,three.id,four.id],automatic:false,merchantId:'12',platformId:'13'});
});

const paidBill={...bill,state:'PAID',canQuote:false,canPay:false,canCancel:false,canReverse:true,canRefund:true,refundable:8000,partialRefunded:0,quote:null};
const emptyList={items:[],hasMore:false,nextTime:null,nextId:null};
test('only merchant detail can submit a positive sub-balance refund in exact cents',async()=>{
  const calls=[],errors=[],c=client({post:async(path,body)=>{calls.push({path,body:plain(body)});return {data:{...paidBill,refundable:6799,partialRefunded:1201}};},get:async()=>({data:emptyList})},errors);
  c.detail={...paidBill};
  await c.action('refund',{amount:'12.01',reason:'少上一道菜'});
  c.merchantDetail=true;
  for(const amount of ['0','-1','8e1','12.001','80','81'])await c.action('refund',{amount,reason:'少上一道菜'});
  await c.action('refund',{amount:'12.01',reason:'   '});
  assert.equal(calls.length,0);
  assert.equal(errors.length,7);
  await c.action('refund',{amount:'12.01',reason:' 少上一道菜 '});
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{path:'/checkout/merchant/bills/9007199254740999/refund',body:{amount:1201,reason:'少上一道菜',requestKey:'request-1'}});
  assert.equal(c.detail.state,'PAID');
  assert.equal(c.detail.refundable,6799);
  assert.equal(c.detail.partialRefunded,1201);
});
test('lost refund response retains its request key even if the authoritative paid balance is now smaller',async()=>{
  const calls=[],errors=[],refreshed={...paidBill,refundable:1,partialRefunded:7999,canRefund:false};
  const c=client({post:async(path,body)=>{calls.push(plain(body));if(calls.length===1)throw 'timeout';return {data:refreshed};},get:async p=>({data:p.endsWith('/bills')?emptyList:refreshed})},errors);
  c.detail={...paidBill};c.merchantDetail=true;
  const fields={amount:'79.99',reason:'少上一道菜'};
  await c.action('refund',fields);
  assert.equal(c.detail.refundable,1);
  assert.deepEqual(errors,['timeout']);
  await c.action('refund',fields);
  assert.deepEqual(calls,[{amount:7999,reason:'少上一道菜',requestKey:'request-1'},{amount:7999,reason:'少上一道菜',requestKey:'request-1'}]);
  await c.action('refund',fields);
  assert.equal(calls.length,2,'successful retry must not remain available');
});
test('changed refund payload and a new refund after success use fresh request keys',async()=>{
  const calls=[],c=client({post:async(path,body)=>{calls.push(plain(body));if(calls.length===1)throw 'timeout';return {data:{...paidBill,refundable:7000,partialRefunded:1000}};},get:async p=>({data:p.endsWith('/bills')?emptyList:{...paidBill}})});
  c.detail={...paidBill};c.merchantDetail=true;
  await c.action('refund',{amount:'10',reason:'原因一'});
  await c.action('refund',{amount:'10',reason:'原因二'});
  await c.action('refund',{amount:'10',reason:'原因二'});
  assert.deepEqual(calls.map(b=>b.requestKey),['request-1','request-2','request-3']);
});
test('uncertain refund keeps its key across reload, another bill, and a different payload',async()=>{
  const calls=[],store=new Map(),globals={util:{orderSessionKey:()=> 'merchant-session'},sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}};
  const secondBill={...paidBill,id:'9007199254740992'},fields={amount:'10',reason:'服务差额'};
  const api={get:async p=>({data:p.endsWith('/bills')?emptyList:p.endsWith(secondBill.id)?secondBill:paidBill}),post:async(p,b)=>{calls.push(plain(b));if(calls.length<=3)throw 'timeout';return {data:{...paidBill,refundable:7000,partialRefunded:1000}};}};
  const setup=ctx=>ctx.window.createCheckout(api,()=>{});
  const a=setup(runtime(globals));await a.open(paidBill.id,true);await a.action('refund',fields);
  await a.action('refund',{...fields,reason:'另一项差额'});
  await a.open(secondBill.id,true);await a.action('refund',fields);
  const b=setup(runtime({...globals,crypto:{randomUUID:()=>'different-key'}}));await b.open(paidBill.id,true);await b.action('refund',fields);
  assert.deepEqual(calls.map(c=>c.requestKey),['request-1','request-2','request-3','request-1']);
  assert.equal(b.pendingRefund?.reason,'另一项差额');
  const different=setup(runtime({...globals,util:{orderSessionKey:()=> 'another-session'}}));await different.open(paidBill.id,true);
  assert.equal(different.pendingRefund,null);
});
test('an explicit 400 rejects the pending refund without hiding its reason',async()=>{
  const errors=[],calls=[],c=client({get:async p=>({data:p.endsWith('/bills')?emptyList:paidBill}),post:async(p,b,settings)=>{
    calls.push(b.requestKey);assert.equal(settings.keepBusinessStatus,true);
    if(calls.length===1)throw {response:{status:400,data:{errorMsg:'退款金额超出余额'}}};
    return {data:paidBill};
  }},errors);
  await c.open(paidBill.id,true);await c.refund({amount:'10',reason:'服务差额'});
  assert.deepEqual(errors,['退款金额超出余额']);assert.equal(c.pendingRefund,null);
  await c.refund({amount:'10',reason:'服务差额'});assert.deepEqual(calls,['request-1','request-2']);
});

// Render the shipped component template using the shipped Vue runtime and a memory host.
// Element wrappers only expose their default slots; all conditions and click handlers are real.
function renderedPanel(){const c=runtime();c.axios={};vm.runInContext(readFileSync(new URL('../frontend/js/vue.js',import.meta.url),'utf8'),c);const Vue=c.Vue;c.document={activeElement:null};const node=(tag,text='')=>({tag,tagName:tag.toUpperCase(),text,children:[],props:{},addEventListener(){},removeEventListener(){},get options(){return this.children.filter(n=>n.tag==='option');}});const renderer=Vue.createRenderer({createElement:tag=>node(tag),createText:text=>node('#text',text),createComment:text=>node('#comment',text),setText:(n,t)=>n.text=t,setElementText:(n,t)=>{n.text=t;n.children=[];},parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]??null,patchProp:(n,k,o,v)=>n.props[k]=v,insert:(n,p,anchor)=>{if(n.parent)n.parent.children=n.parent.children.filter(v=>v!==n);n.parent=p;const i=anchor?p.children.indexOf(anchor):-1;if(i<0)p.children.push(n);else p.children.splice(i,0,n);},remove:n=>{if(n.parent)n.parent.children=n.parent.children.filter(v=>v!==n);n.parent=null;}});const component=c.window.SmartLifeCheckoutPanel;const state=component.data.call({$message:{error(){}}});state.client.detail=structuredClone(bill);state.client.detailOpen=true;state.client.merchant=true;state.client.options={vouchers:[],merchants:[],platforms:[],hasMoreVouchers:true,nextVoucherId:'9007199254740998'};const render=new Function('Vue',compile(component.template,{mode:'function'}).code)(Vue);const app=renderer.createApp({...component,created:undefined,beforeUnmount:undefined,data:()=>state,render});for(const name of ['el-button','el-dialog','el-input','el-select','el-option'])app.component(name,{setup:(props,{slots,attrs})=>()=>Vue.h(name==='el-button'?'button':'div',attrs,slots.default?.())});app.config.errorHandler=(error)=>{throw error;};const root=node('root'),instance=app.mount(root);function all(n=root){return[n,...n.children.flatMap(all)];}function text(n){return n.text+n.children.map(text).join('');}return{Vue,instance,all,text,app,renderer,node,context:c};}
test('voucher load-more control renders only while more options exist and invokes pagination',async()=>{const view=renderedPanel();let loads=0;view.instance.client.loadMoreVouchers=()=>{loads++;};const button=view.all().find(n=>n.tag==='button'&&view.text(n).includes('加载更多已购券'));assert.ok(button,'older paid vouchers must be reachable');button.props.onClick();assert.equal(loads,1);view.instance.client.options.hasMoreVouchers=false;await view.Vue.nextTick();assert.ok(!view.all().some(n=>n.tag==='button'&&view.text(n).includes('加载更多已购券')));view.app.unmount();});
test('voucher checkbox controls keep selected coupons removable when the cap is reached',async()=>{
 const view=renderedPanel();
 view.instance.client.options.vouchers=exactIds.map((id,i)=>candidate(id,i!==4));
 await view.Vue.nextTick();
 const inputs=()=>view.all().filter(n=>n.tag==='input'&&n.props.type==='checkbox'&&exactIds.includes(n.props.value));
 assert.equal(inputs().length,5);
 assert.equal(inputs()[4].props.disabled,true);
 for(const input of inputs().slice(0,3))input.props.onChange({target:{checked:true}});
 await view.Vue.nextTick();
 assert.ok(inputs().slice(0,3).every(n=>n.props.checked&&!n.props.disabled));
 assert.equal(inputs()[3].props.disabled,true);
 inputs()[0].props.onChange({target:{checked:false}});
 await view.Vue.nextTick();
 assert.equal(inputs()[3].props.disabled,false);
 view.app.unmount();
});
test('receipt renders separate exact voucher IDs and server amounts, with legacy aggregates intact',async()=>{
 const view=renderedPanel(), calc={total:18000,excluded:2000,eligible:16000,merchantDiscount:200,voucherDeduction:7300,unusedVoucherValue:1900,previousPaid:6100,platformDiscount:500,payable:10000,totalCash:16100,cashSaving:1900};
 const text=()=>view.text(view.all()[0]);
 const rows=()=>view.all().filter(n=>n.props['data-voucher-id']);
 view.instance.client.detail={...paidBill,settlement:{calculation:calc}};
 await view.Vue.nextTick();
 assert.equal(rows().length,0);
 assert.match(text(),/代金券抵扣−￥73\.00/);
 view.instance.client.detail={...bill,quote:{...bill.quote,calculation:{...calc,voucherLines:[
   {id:exactIds[0],base:15800,threshold:15000,price:3000,face:4000,deduction:4000,unused:0},
   {id:exactIds[1],base:11800,threshold:11000,price:3100,face:5200,deduction:3300,unused:1900}
 ]}}};
 await view.Vue.nextTick();
 assert.deepEqual(rows().map(n=>n.props['data-voucher-id']),exactIds.slice(0,2));
 for(const amount of ['118.00','110.00','31.00','52.00','33.00','19.00'])assert.ok(view.text(rows()[1]).includes('￥'+amount));
 view.app.unmount();
});
test('settlement refund summary is visible to the customer but the partial refund form is merchant-only',async()=>{
 const view=renderedPanel(),input=()=>view.all().find(n=>n.props['aria-label']==='部分退款金额');
 const summary=()=>view.all().find(n=>typeof n.props.class==='string'&&n.props.class.split(' ').includes('checkout-refund-summary'));
 view.instance.client.detail={...paidBill,partialRefunded:731,refundable:7269};
 await view.Vue.nextTick();
 assert.equal(input(),undefined);
 assert.match(view.text(summary()),/￥7\.31.*￥72\.69/);
 view.instance.client.merchantDetail=true;
 await view.Vue.nextTick();
 assert.ok(input());
 assert.ok(view.all().some(n=>n.tag==='button'&&view.text(n)==='确认部分退款'));
 view.instance.client.detail={...paidBill,state:'REVERSED',partialRefunded:731,refundable:0,canRefund:false,canReverse:false,reversal:{refundAmount:7269},reversalReason:'整单误录'};
 await view.Vue.nextTick();
 assert.equal(input(),undefined);
 assert.match(view.text(summary()),/￥7\.31.*￥0\.00.*￥72\.69.*整单误录/);
 assert.match(view.text(view.all()[0]),/恢复权益/);
 view.app.unmount();
});
test('rule cap input renders for discount rules only',async()=>{const view=renderedPanel();assert.ok(!view.all().some(n=>n.tag==='label'&&view.text(n).includes('优惠封顶')));view.instance.rule.kind='DISCOUNT';await view.Vue.nextTick();assert.ok(view.all().some(n=>n.tag==='label'&&view.text(n).includes('优惠封顶')));view.app.unmount();});
test('checkout shows one current refund state and separates scrollable details from actions',()=>{
 const component=runtime().window.SmartLifeCheckoutPanel;
 const label=bill=>component.computed.detailStatus.call({...component.methods,client:{detail:bill}});
 assert.equal(label({...paidBill,partialRefunded:1500}),'已部分退款');
 assert.equal(label({...paidBill,state:'REVERSED',partialRefunded:1500}),'已全额撤销');
 assert.match(component.template,/<template #header>/);
 assert.match(component.template,/ref="detailBody"/);
 assert.match(component.template,/<template #footer>/);
});
test('checkout closes immediately so the previous animation cannot close a reopened bill',()=>{
 const component=runtime().window.SmartLifeCheckoutPanel;
 const c=client({});
 c.detail={...paidBill};c.detailOpen=true;
 component.methods.closeDetail.call({client:c});
 assert.equal(c.detailOpen,false);
 assert.equal(c.detail,null);
 assert.equal(c.detailGeneration,1);
 assert.match(component.template,/:model-value="client\.detailOpen" :before-close="closeDetail"/);
 assert.match(component.template,/@click="closeDetail">关闭/);
 assert.doesNotMatch(component.template,/@closed="client\.close\(\)"/);
});
test('refund then reversal use inline authoritative state without leaving a refund toast visible',async()=>{
 const component=runtime().window.SmartLifeCheckoutPanel;
 const events=[];
 const view={
   refundAmount:'15',refundReason:'误收',reason:'撤销原因',...component.methods,
   client:{detailGeneration:1,detail:{...paidBill},async action(kind){
     this.detail={...this.detail,partialRefunded:1500,state:kind==='reverse'?'REVERSED':'PAID'};return true;
   }},
   $confirm:async()=>{},$message:{success:t=>events.push(t)},$refs:{detailBody:{scrollTop:500}},$nextTick:async cb=>cb()
 };
 await view.act('refund');
 assert.equal(view.refundAmount,'');
 assert.equal(view.$refs.detailBody.scrollTop,0);
 view.$refs.detailBody.scrollTop=450;
 await view.act('reverse');
 assert.equal(view.client.detail.state,'REVERSED');
 assert.equal(view.$refs.detailBody.scrollTop,0);
 assert.deepEqual(events,[]);
});
test('actual shop page binds bill creation to exact route ID despite numeric shop response',async()=>{
 const view=renderedPanel();view.app.unmount();const c=view.context;const requests=[],errors=[];
 c.window.location={search:'?id=9007199254740999'};c.sessionStorage={getItem(){return null;}};
 c.axios={defaults:{},interceptors:{request:{use(){}},response:{use(){}}},post:async(path,body)=>{requests.push({path,body});return {data:structuredClone(bill)};}};
 vm.runInContext(readFileSync(new URL('../frontend/js/common.js',import.meta.url),'utf8')+'\nwindow.fixtureUtil=util;',c);
 const page=readFileSync(new URL('../frontend/shop-detail.html',import.meta.url),'utf8');
 const binding=page.match(/<bill-create\b[^>]*><\/bill-create>/)[0];
 const render=new Function('Vue',compile(binding,{mode:'function'}).code)(view.Vue);
 const app=view.renderer.createApp({data:()=>({shop:{id:9007199254740999},util:c.window.fixtureUtil}),render});
 app.component('bill-create',c.window.SmartLifeBillCreate);
 for(const name of ['el-button','el-dialog'])app.component(name,{setup:(props,{slots,attrs})=>()=>view.Vue.h(name==='el-button'?'button':'div',attrs,slots.default?.())});
 app.config.globalProperties.$message={error:e=>errors.push(e)};app.config.errorHandler=e=>{throw e;};
 const root=view.node('root');app.mount(root);const child=root._vnode.component.subTree.component.proxy;
 assert.equal(child.shopId,'9007199254740999');
 await child.client.create(child.shopId,'180.001','20');assert.equal(requests.length,0);assert.ok(errors[0].includes('金额'));
 await child.client.create(child.shopId,'180.00','20');assert.equal(requests.length,1);assert.equal(requests[0].body.shopId,'9007199254740999');assert.equal(requests[0].body.total,18000);app.unmount();
});
