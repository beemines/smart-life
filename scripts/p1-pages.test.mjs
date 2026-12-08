import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {parse} from '@vue/compiler-dom';

function page(file,axios,initial=[]) {
  let definition;const storage=new Map(initial);
  axios.defaults={};axios.interceptors={request:{use(){}},response:{use(){}}};
  const context=vm.createContext({axios,sessionStorage:{get length(){return storage.size;},key:i=>[...storage.keys()][i]??null,
    getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    console:{log(){}},window:{location:{search:''}},location:{},crypto:{randomUUID:()=> 'opaque-session'},
    FormData:class {append(){}},URLSearchParams,mountSmartLife:options=>{definition=options;return {};}});
  vm.runInContext(readFileSync(new URL('../frontend/js/common.js',import.meta.url),'utf8'),context);
  const html=readFileSync(new URL('../frontend/'+file,import.meta.url),'utf8');
  const script=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).find(s=>s.includes('mountSmartLife'));
  vm.runInContext(script,context);return {definition,storage,context,html};
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};

test('both login pages associate the consent control and its text without swallowing policy links',()=>{
  const elements=node=>[...(node.type===1?[node]:[]),...(node.children||[]).flatMap(elements)];
  const attr=(node,name)=>node.props.find(prop=>prop.type===6&&prop.name===name)?.value?.content;
  for(const file of ['login.html','login2.html']){
    const {html}=page(file,{});
    const nodes=elements(parse(html));
    const label=nodes.find(node=>node.tag==='label'&&node.children.some(child=>child.content?.includes('我已阅读并同意')));
    assert.ok(label,`${file}: agreement text must be a native label`);
    const input=nodes.find(node=>node.tag==='input'&&attr(node,'id')===attr(label,'for'));
    assert.ok(attr(label,'for')&&input,`${file}: label must target the real input`);
    assert.equal(attr(input,'type'),'checkbox',`${file}: agreement must support both check and uncheck`);
    const name=nodes.find(node=>attr(node,'id')===attr(input,'aria-labelledby'));
    assert.ok(attr(input,'aria-labelledby')&&name,`${file}: checkbox must have a descriptive accessible name`);
    assert.equal(elements(name).filter(node=>node.tag==='a').length,2);
    assert.ok(elements(name).filter(node=>node.tag==='label').every(node=>!elements(node).some(child=>child.tag==='a')));
  }
});

test('both login handlers require explicit consent and block again after unchecking',async()=>{
  for(const file of ['login.html','login2.html']){
    const errors=[],requests=[];
    const p=page(file,{post:async(path,body)=>{requests.push({path,body});return {data:'demo-token'};}});
    assert.equal(p.definition.data.agreedToTerms,false,`${file}: never opt in by default`);
    const state={...p.definition.data,form:{phone:'13900000000',code:'123456',password:'fixture'},$message:{error:message=>errors.push(message)}};
    p.definition.methods.login.call(state);await flush();
    assert.equal(requests.length,0);
    state.agreedToTerms=true;
    p.definition.methods.login.call(state);await flush();
    assert.deepEqual(requests.map(request=>request.path),['/user/login']);
    state.agreedToTerms=false;
    p.definition.methods.login.call(state);await flush();
    assert.equal(requests.length,1);
    assert.deepEqual(errors,['请先确认阅读用户协议！','请先确认阅读用户协议！']);
  }
});

test('footer routes all 5 bottom navigation items to live pages',()=>{
  const ctx=vm.createContext({location:{}});
  const footer=vm.runInContext(readFileSync(new URL('../frontend/js/footer.js',import.meta.url),'utf8')+'\nSmartLifeFooter',ctx);
  const state={};
  for(const [action,target] of [
    [0,'/blog-edit.html'],
    [1,'/'],
    [2,'/shop-list.html?type=10001&name=%E7%BE%8E%E9%A3%9F&sortBy=score'],
    [3,'/info.html#orders'],
    [4,'/info.html']
  ]){
    footer.methods.toPage.call(state,action);
    assert.equal(ctx.location.href,target);
  }
});

test('homepage distinguishes an empty feed from a network error',async()=>{
  for(const [success,status,notice] of [[true,'ready','暂无探店笔记'],[false,'error','探店笔记加载失败']]){
    const p=page('index.html',{get:async()=>{if(!success)throw new Error('offline');return {data:[]};}});
    const state={...p.definition.data,$message:{error(){}}};
    p.definition.methods.queryHotBlogsScroll.call(state);
    await flush();
    assert.equal(state.blogsStatus,status);
    assert.ok(p.html.includes(notice));
    assert.equal(state.blogs.length,0);
  }
});

test('homepage shows a category icon even when there is no configured image',()=>{
  const {html}=page('index.html',{});
  assert.match(html,/<img v-if="t\.icon"[^>]*>\s*<i v-else class="el-icon-menu category-fallback"/);
});

test('homepage category grid can expand without sitting behind the feed',()=>{
  const {html}=page('index.html',{});
  const css=readFileSync(new URL('../frontend/css/index.css',import.meta.url),'utf8');
  assert.match(html,/<button type="button" class="type-box"[^>]+@click="toShopList/);
  assert.match(css,/\.type-list\s*\{[^}]*display:\s*grid[^}]*overflow-y:\s*auto/);
  assert.match(css,/\.blog-list\s*\{[^}]*min-height:\s*0[^}]*flex:\s*1/);
});

test('homepage normalizes cover layout and keeps a usable link when an image is missing',()=>{
  const {html}=page('index.html',{});
  const css=readFileSync(new URL('../frontend/css/index.css',import.meta.url),'utf8');
  assert.match(html,/<a class="blog-link" :href="noteUrl\(b.id\)">/);
  assert.match(html,/@error="b.img = ''"/);
  assert.match(html,/暂无封面/);
  assert.match(css,/\.home-feed-grid\s*\{[^}]*grid-template-columns:[^;]*minmax\(0,[^;]+;/);
  assert.match(css,/\.blog-img img\s*\{[^}]*object-fit:\s*cover/);
});

test('personal notes distinguish failure and empty data and link to their existing detail route',async()=>{
  for(const failure of [false,true]){
    const p=page('info.html',{get:async()=>{if(failure)throw Error('offline');return {data:[]};}});
    const state={...p.definition.data,$message:{error(){}}};
    await p.definition.methods.queryBlogs.call(state);
    assert.equal(state.blogsStatus,failure?'error':'ready');
    assert.match(p.html,/暂无笔记/);
    assert.match(p.html,/笔记加载失败/);
    assert.match(p.html,/<a v-for="b in blogs"[^>]*:href="noteUrl\(b.id\)"/);
  }
});

test('homepage routes a submitted shop name to the existing results page',()=>{
  const p=page('index.html',{});
  p.definition.methods.searchShops.call({shopQuery:'  茶 & 餐厅  '});
  assert.equal(p.context.location.href,'/shop-list.html?q=%E8%8C%B6%20%26%20%E9%A4%90%E5%8E%85');
  assert.match(p.html,/<a class="header-icon" href="\/info.html"/);
});

test('home feed loads the next page at the real scroll boundary and stops on the last short page',async()=>{
  const calls=[];
  const p=page('index.html',{get:async path=>{calls.push(path);return {data:calls.length===1?Array.from({length:10},(_,i)=>({id:i+1,images:'/one'})):[{id:11,images:'/two'}]};}});
  const state={...p.definition.data,...p.definition.methods,$message:{error:assert.fail}};
  await state.queryHotBlogsScroll();
  const bottom={target:{scrollTop:73,clientHeight:27,offsetHeight:27,scrollHeight:100}};
  state.onScroll(bottom);state.onScroll(bottom);await flush();
  state.onScroll(bottom);await flush();
  assert.equal(state.blogs.length,11);
  assert.deepEqual(calls,['/blog/hot?current=1','/blog/hot?current=2']);
});

test('shop results reuse name lookup and replace the list when switching category sort',async()=>{
  const requests=[];
  const p=page('shop-list.html',{get:async (path,opts)=>{requests.push([path,opts]);return {data:[{id:requests.length,images:'/first,/second'}]};}});
  const state={...p.definition.data,...p.definition.methods,searchQuery:'茶 & 厅',params:{typeId:1,current:1,sortBy:''},$message:{error:assert.fail}};
  await state.queryShops();
  assert.equal(requests[0][0],'/shop/of/name?name=%E8%8C%B6%20%26%20%E5%8E%85&current=1');
  state.searchQuery='';state.queryVersion++;
  await state.sortAndQuery('score');
  assert.equal(requests[1][0],'/shop/of/type');
  assert.equal(requests[1][1].params.sortBy,'score');
  assert.equal(requests[1][1].params.current,1);
  assert.equal(state.shops.length,1);
  assert.equal(state.shops[0].id,2);
});

test('detail pages show their real title and counts, not hardcoded example reviews',()=>{
  const shop=readFileSync(new URL('../frontend/shop-detail.html',import.meta.url),'utf8');
  const blog=readFileSync(new URL('../frontend/blog-detail.html',import.meta.url),'utf8');
  assert.match(shop,/网友评价[^\n]*shop\.comments/);
  assert.match(shop,/暂无可用代金券/);
  assert.match(blog,/<h1[^>]*>\{\{blog\.title\}\}<\/h1>/);
  assert.match(blog,/笔记评论[^\n]*blog\.comments/);
  assert.doesNotMatch(shop+blog,/119条评价|叶小乙|拱墅区好评榜第3名/);
});

test('actual response handler preserves actionable image and permission errors',async()=>{
  let rejectResponse;
  const axios={defaults:{},interceptors:{request:{use(){}},response:{use(ok,fail){rejectResponse=fail;}}}};
  vm.runInNewContext(readFileSync(new URL('../frontend/js/common.js',import.meta.url),'utf8'),{
    axios,sessionStorage:{getItem(){return null;}},console:{log(){}},window:{location:{search:''}}
  });
  await assert.rejects(rejectResponse({response:{status:400,data:{success:false,errorMsg:'文件不是有效图片'}}}),error=>error==='文件不是有效图片');
  await assert.rejects(rejectResponse({response:{status:403,data:{success:false,errorMsg:'无权删除该文件'}}}),error=>error==='无权删除该文件');
});

test('actual upload handler stores the server name without a fabricated multipart boundary',async()=>{
  let config;
  const p=page('blog-edit.html',{post:async(path,body,opts)=>{config=opts;return {data:'/blogs/1/2/id.png'};}});
  const state={fileList:[],$refs:{fileInput:{files:[{}]}},$message:{error:assert.fail}};
  p.definition.methods.fileSelected.call(state);await flush();
  assert.deepEqual(state.fileList,['/blogs/1/2/id.png']);
  assert.equal(config?.headers?.['Content-Type'],undefined);
  assert.match(p.html,/:src="['"]\/imgs['"]\s*\+\s*f"/);
});
test('actual delete handler uses DELETE and the original server name',async()=>{
  let sent;
  const p=page('blog-edit.html',{delete:async(path,options)=>{sent={path,name:options.params.name};return {};},get:async()=>{assert.fail('GET must not delete');}});
  const state={fileList:['/blogs/1/2/id.png'],$message:{error:assert.fail}};
  p.definition.methods.deletePic.call(state,0);await flush();
  assert.equal(sent.path,'/upload/blog');assert.equal(sent.name,'/blogs/1/2/id.png');assert.deepEqual(state.fileList,[]);
});
test('blog publishing keeps display URLs while internal filenames stay original',async()=>{
  let body;const p=page('blog-edit.html',{post:async(path,data)=>{body=data;return {};}});
  p.definition.methods.submitBlog.call({params:{title:'fixture',content:'fixture body'},fileList:['/blogs/1/2/id.png'],selectedShop:{id:1},$message:{error:assert.fail}});await flush();
  assert.equal(body.images,'/imgs/blogs/1/2/id.png');
});
test('blog publishing blocks blank submissions and file upload resets input for re-selection',async()=>{
  let posts=0;const errors=[];
  const p=page('blog-edit.html',{post:async()=>{posts++;return {data:'/blogs/1/a.png'};}});
  p.definition.methods.submitBlog.call({params:{},fileList:[],selectedShop:{},$message:{error:m=>errors.push(m)}});
  assert.equal(posts,0);assert.equal(errors[0],'请填写笔记标题');
  const input={files:[{}],value:'C:\\fakepath\\a.png'};
  const state={fileList:[],$refs:{fileInput:input},$message:{error:assert.fail}};
  p.definition.methods.fileSelected.call(state);await flush();
  assert.equal(input.value,'');assert.deepEqual(state.fileList,['/blogs/1/a.png']);
});
test('login sendCode only starts cooldown after server accepts phone',async()=>{
  const errors=[];
  const p=page('login.html',{post:async()=>Promise.reject('手机号格式错误！')});
  const state={...p.definition.data,form:{phone:'123'},$message:{error:m=>errors.push(m),success(){}}};
  p.definition.methods.sendCode.call(state);await flush();
  assert.equal(state.disabled,false);assert.equal(state.codeBtnMsg,'发送验证码');assert.deepEqual(errors,['手机号格式错误！']);
});
test('frontend removes raw v-html and mock wording across shipped UI files',()=>{
  for(const rel of ['blog-detail.html','other-info.html','info.html','info-edit.html','shop-detail.html','blog-edit.html','login.html','login2.html','js/checkout.js','js/order-lifecycle.js','js/voucher-batches.js']){
    const text=readFileSync(new URL('../frontend/'+rel,import.meta.url),'utf8');
    assert.doesNotMatch(text,/\bv-html\b/,`${rel} must not use v-html`);
    assert.doesNotMatch(text,/模拟/,`${rel} must not show mock wording`);
  }
});
test('actual logout clears token, user info and order cache for the login',async()=>{
  const p=page('info.html',{post:async()=>({})},[['token','old-token'],['userInfo','old-info'],['smartlife:order-session','old-session'],['smartlife:order:old-session:1','old-order']]);
  p.definition.methods.logout.call({$message:{error:assert.fail}});await flush();
  for(const key of ['token','userInfo','smartlife:order-session','smartlife:order:old-session:1']) assert.equal(p.storage.has(key),false,key);
});
test('concurrent and duplicate image deletions remove acknowledged names rather than stale indices',async()=>{
  for(const duplicate of [false,true]){
    const responses=[];
    const p=page('blog-edit.html',{delete:()=>new Promise(resolve=>responses.push(resolve))});
    const state={fileList:['/blogs/a.png','/blogs/b.png','/blogs/c.png'],$message:{error:assert.fail}};
    p.definition.methods.deletePic.call(state,0);
    p.definition.methods.deletePic.call(state,duplicate?0:1);
    responses[0]({});await flush();responses[1]({});await flush();
    assert.deepEqual(state.fileList,duplicate?['/blogs/b.png','/blogs/c.png']:['/blogs/c.png']);
  }
});
