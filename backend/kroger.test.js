import test from 'node:test';
import assert from 'node:assert/strict';
import {createKroger,mountKroger} from './kroger.js';
const env={KROGER_ENVIRONMENT:'certification',KROGER_CLIENT_ID:'test-client',KROGER_CLIENT_SECRET:'test-secret',KROGER_REDIRECT_URI:'https://grochr-api-production.up.railway.app/api/kroger/callback'};
const json=x=>new Response(JSON.stringify(x),{status:200});
test('certification catalog uses correct host, scope, location, and returned price',async()=>{
  const requests=[];
  const c=createKroger(env,async(url,options)=>{
    requests.push([url,options]);
    if(url.includes('/oauth2/token'))return json({access_token:'catalog',expires_in:3600});
    if(url.includes('/locations'))return json({data:[{locationId:'01400751',name:'Kroger',address:{city:'Cincinnati'}}]});
    return json({data:[{upc:'0001111040101',description:'Milk',items:[{size:'1 gal',price:{regular:4.99,promo:3.49}}]},{upc:'0001111040102',description:'No price',items:[{}]}]});
  });
  assert.equal(c.configured,true);
  const stores=await c.locations('45202');assert.equal(stores[0].id,'01400751');
  const products=await c.products(stores[0].id,'milk');assert.equal(products[0].price,3.49);assert.equal(products[1].price,null);
  assert.equal(requests.length,3);assert.match(requests[0][0],/^https:\/\/api-ce\.kroger\.com\//);assert.equal(requests[0][1].body.get('scope'),'product.compact');
  assert.equal(new URL(requests[2][0]).searchParams.get('filter.locationId'),'01400751');
});
test('customer OAuth and cart use independent credentials and a write-only scope',async()=>{
  const requests=[];
  const c=createKroger(env,async(url,options)=>{requests.push([url,options]);return url.endsWith('/cart/add')?new Response(null,{status:204}):json({access_token:'customer-token',expires_in:300});});
  const url=new URL(c.authorizationUrl('unique-state'));
  assert.equal(url.searchParams.get('scope'),'cart.basic:write');assert.equal(url.searchParams.get('state'),'unique-state');assert.equal(url.searchParams.has('client_secret'),false);
  const access=await c.exchange('one-time-code');
  await c.add(access.value,[{upc:'0001111040101',quantity:2,modality:'PICKUP'}]);
  assert.equal(requests[0][1].body.get('grant_type'),'authorization_code');assert.equal(requests[1][1].method,'PUT');assert.equal(requests[1][1].headers.Authorization,'Bearer customer-token');
});
test('fails closed on config errors and avoids fallback prices',async()=>{
  assert.equal(createKroger({...env,KROGER_ENVIRONMENT:'typo'}).configured,false);
  const c=createKroger(env,async()=>new Response('denied',{status:401}));
  await assert.rejects(c.locations('45202'),e=>e.status===401&&e.phase==='token');
});

test('callback state is single-use and cart demands a connected session and valid quantities',async()=>{
 const routes=new Map(),app=Object.fromEntries(['get','post','put'].map(method=>[method,(path,...handlers)=>routes.set(method+' '+path,handlers)]));
 const db={query:async()=>({rowCount:1})};
 const calls=[];
 const client={configured:true,mode:'certification',authorizationUrl:state=>'https://example.test/?state='+state,exchange:async code=>({value:'linked-token',expires:Date.now()+100000}),add:async(...args)=>{calls.push(args);}};
 const auth=(req,res,next)=>next();
 mountKroger(app,db,auth,client);
 async function call(method,path,{query={},body={},token='a'.repeat(64)}={}){
   const req={query,body,customer:'1',get:()=> 'Bearer '+token};
   const res={code:200,data:null,status(code){this.code=code;return this;},type(){return this;},json(data){this.data=data;return this;},send(data){this.data=data;return this;}};
   const handlers=routes.get(method+' /api/kroger/'+path);
   async function next(i=0){if(handlers[i])await handlers[i](req,res,()=>next(i+1));}
   await next();await new Promise(resolve=>setImmediate(resolve));return res;
 }
 const items=[{upc:'0001111040101',quantity:1,modality:'PICKUP'}];
 assert.equal((await call('put','cart',{body:{items}})).code,401);
 const authRes=await call('post','authorize');const state=new URL(authRes.data.url).searchParams.get('state');
 assert.equal((await call('get','callback',{query:{state,code:'test'}})).code,200);
 assert.equal((await call('get','callback',{query:{state,code:'reused'}})).code,400);
 assert.equal((await call('get','status')).data.connected,true);
 assert.equal((await call('get','status',{token:'b'.repeat(64)})).data.connected,false);
 assert.equal((await call('put','cart',{body:{items:[{...items[0],quantity:0}]}})).code,400);
 assert.equal(calls.length,0);
 assert.equal((await call('put','cart',{body:{items}})).data.ok,true);assert.equal(calls.length,1);
 await call('post','disconnect');assert.equal((await call('get','status')).data.connected,false);
});

test('guest catalog middleware allows read-only searches but keeps authorization and cart protected',async()=>{
 const routes=new Map(),app=Object.fromEntries(['get','post','put'].map(method=>[method,(path,...handlers)=>routes.set(method+' '+path,handlers)]));
 const auth=(req,res,next)=>next(),perIp=(req,res,next)=>next(),quota=(req,res,next)=>next();
 const client={configured:true,mode:'certification'};
 mountKroger(app,{},auth,client,[perIp,quota]);
 for(const path of ['/api/kroger/locations','/api/kroger/products']){
  const handlers=routes.get('get '+path);
  assert.equal(handlers[0],perIp);assert.equal(handlers[1],quota);assert.ok(!handlers.includes(auth));
 }
 assert.equal(routes.get('post /api/kroger/authorize')[0],auth);
 assert.equal(routes.get('put /api/kroger/cart')[0],auth);
 assert.equal(routes.get('get /api/kroger/status')[0],auth);
});

test('production catalog exclusively uses production credentials and host',async()=>{
  assert.equal(createKroger({...env,KROGER_ENVIRONMENT:'production'}).configured,false);
  const requests=[];
  const prod={...env,KROGER_ENVIRONMENT:'production',KROGER_PRODUCTION_CLIENT_ID:'live-id',KROGER_PRODUCTION_CLIENT_SECRET:'live-secret'};
  const fetcher=async(url,options)=>{requests.push([url,options]);return url.endsWith('/oauth2/token')?json({access_token:'live-catalog',expires_in:3500}):json({data:[]});};
  const client=createKroger(prod,fetcher);
  assert.equal(client.configured,true);
  assert.equal(new URL(client.authorizationUrl('state')).searchParams.get('client_id'),'live-id');
  await client.locations('93701');
  assert.match(requests[0][0],/^https:\/\/api\.kroger\.com\/v1\//);
  assert.equal(Buffer.from(requests[0][1].headers.Authorization.slice(6),'base64').toString(),'live-id:live-secret');
  const cert=createKroger({...prod,KROGER_ENVIRONMENT:'certification'},fetcher);
  assert.equal(new URL(cert.authorizationUrl('state')).searchParams.get('client_id'),'test-client');
});

test('production cart rejects requests without matching live-environment consent',async()=>{
  const routes=new Map(),app=Object.fromEntries(['get','post','put'].map(method=>[method,(path,...handlers)=>routes.set(method+' '+path,handlers)]));
  let writes=0;
  const client={configured:true,mode:'production',add:async()=>{writes++;}};
  mountKroger(app,{},(req,res,next)=>next(),client);
  const handlers=routes.get('put /api/kroger/cart');
  const res={code:200,status(code){this.code=code;return this;},json(payload){this.data=payload;return this;}};
  const req={get:()=> 'Bearer '+'a'.repeat(64),body:{environment:'certification',items:[{upc:'0001111040101',quantity:1,modality:'PICKUP'}]}};
  await handlers.at(-1)(req,res);
  assert.equal(res.code,409);assert.equal(writes,0);
});

test('unscoped production diagnostic uses documented grant and reports safe error code',async()=>{
 const prod={...env,KROGER_ENVIRONMENT:'production',KROGER_PRODUCTION_CLIENT_ID:' live-id ',KROGER_PRODUCTION_CLIENT_SECRET:' live-secret '};
 const c=createKroger(prod,async(url,options)=>{
  assert.equal(url,'https://api.kroger.com/v1/connect/oauth2/token');
  assert.equal(options.body.get('grant_type'),'client_credentials');
  assert.equal(options.body.has('scope'),false);
  assert.equal(Buffer.from(options.headers.Authorization.slice(6),'base64').toString(),'live-id:live-secret');
  return new Response(JSON.stringify({error:'invalid_client',error_description:'Do not log this text'}),{status:401});
 });
 await assert.rejects(c.verifyCredentials(),e=>e.status===401&&e.oauthCode==='invalid_client'&&!e.message.includes('Do not log'));
});
