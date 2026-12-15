import { randomBytes, createHash } from 'node:crypto';

const sha = value => createHash('sha256').update(value).digest('hex');
const authSession = req => sha(req.get('authorization').slice(7));
const positivePrice = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
class ProviderError extends Error {
  constructor(phase, status, oauthCode) { super('Kroger ' + phase + ' failed'); this.phase=phase; this.status=status; this.oauthCode=oauthCode; }
}

export function createKroger(env=process.env, fetcher=fetch) {
  const mode=env.KROGER_ENVIRONMENT;
  const base=mode==='certification'?'https://api-ce.kroger.com/v1':mode==='production'?'https://api.kroger.com/v1':null;
  const redirect=env.KROGER_REDIRECT_URI;
  const rawId=mode==='production'?env.KROGER_PRODUCTION_CLIENT_ID:env.KROGER_CLIENT_ID;
  const rawSecret=mode==='production'?env.KROGER_PRODUCTION_CLIENT_SECRET:env.KROGER_CLIENT_SECRET;
  const clientId=typeof rawId==='string'?rawId.trim():'';
  const clientSecret=typeof rawSecret==='string'?rawSecret.trim():'';
  const configured=Boolean(base && clientId && clientSecret && redirect==='https://grochr-api-production.up.railway.app/api/kroger/callback');
  let catalog, pending;
  async function request(path, options, phase) {
    if(!configured) throw new ProviderError('configuration',503);
    let response;
    try { response=await fetcher(base+path,{...options,redirect:'error',signal:AbortSignal.timeout(12000)}); }
    catch { throw new ProviderError(phase,502); }
    if(!response.ok){
      let oauthCode;
      if(phase==='token'){
        // Do not emit response bodies or error descriptions, which could include secrets.
        const body=await response.json().catch(()=>null);
        const raw=body?.error??body?.errors?.error??body?.errors?.code;
        if(typeof raw==='string'&&['invalid_client','invalid_scope','invalid_grant','invalid_request','unauthorized_client','unsupported_grant_type','access_denied'].includes(raw))oauthCode=raw;
      }
      throw new ProviderError(phase,response.status,oauthCode);
    }
    if(response.status===204) return null;
    try { return await response.json(); } catch { throw new ProviderError(phase,502); }
  }
  async function token(parameters) {
    const data=await request('/connect/oauth2/token',{
      method:'POST',headers:{'Authorization':'Basic '+Buffer.from(clientId+':'+clientSecret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},
      body:new URLSearchParams(parameters)
    },'token');
    if(typeof data.access_token!=='string'||!data.access_token||!Number.isFinite(Number(data.expires_in))||Number(data.expires_in)<=0)throw new ProviderError('token',502);
    return {value:data.access_token,expires:Date.now()+Math.max(0,Number(data.expires_in)-30)*1000};
  }
  async function catalogToken() {
    if(catalog?.expires>Date.now())return catalog.value;
    if(!pending)pending=token({grant_type:'client_credentials',scope:'product.compact'}).then(t=>catalog=t).finally(()=>pending=null);
    return (await pending).value;
  }
  async function get(path, params, phase) {
    const access=await catalogToken();
    return request(path+'?'+new URLSearchParams(params),{headers:{Authorization:'Bearer '+access,Accept:'application/json'}},phase);
  }
  async function locations(zip) {
    const data=await get('/locations',{'filter.zipCode.near':zip,'filter.radiusInMiles':'25','filter.limit':'12'},'locations');
    if(!Array.isArray(data?.data))throw new ProviderError('locations',502);
    return data.data.map(x=>({id:String(x.locationId||''),name:String(x.name||x.chain||'Kroger store'),chain:String(x.chain||''),address:[x.address?.addressLine1,x.address?.city,x.address?.state,x.address?.zipCode].filter(Boolean).join(', ')})).filter(x=>/^\d{6,12}$/.test(x.id));
  }
  async function products(location, term) {
    const data=await get('/products',{'filter.locationId':location,'filter.term':term,'filter.limit':'30'},'products');
    if(!Array.isArray(data?.data))throw new ProviderError('products',502);
    return data.data.map(x=>{
      const item=x.items?.[0];
      const regular=positivePrice(item?.price?.regular),promo=positivePrice(item?.price?.promo);
      // A zero promotional price is commonly a missing promotion; never invent a sale.
      const price=promo!==null&&promo>0&&(regular===null||promo<regular)?promo:regular;
      const image=x.images?.find(i=>i.perspective==='front')?.sizes?.find(s=>s.size==='medium')?.url;
      return {upc:String(x.upc||''),name:String(x.description||'Product'),brand:String(x.brand||''),size:String(item?.size||''),price,regular,delivery:item?.fulfillment?.delivery===true,pickup:item?.fulfillment?.curbside===true,image:typeof image==='string'&&image.startsWith('https://')?image:null};
    }).filter(x=>/^\d{13}$/.test(x.upc));
  }
  function authorizationUrl(state) {
    if(!configured)throw new ProviderError('configuration',503);
    return base+'/connect/oauth2/authorize?'+new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',scope:'cart.basic:write',state});
  }
  const verifyCredentials=async()=>{await token({grant_type:'client_credentials'});return true;};
  const exchange=code=>token({grant_type:'authorization_code',code,redirect_uri:redirect});
  const add=(access,items)=>request('/cart/add',{method:'PUT',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({items})},'cart');
  return {configured,mode,locations,products,authorizationUrl,exchange,add,verifyCredentials};
}

export function mountKroger(app, db, authMiddleware, client=createKroger(), catalogMiddleware=[authMiddleware]) {
  const states=new Map(), connections=new Map(), sending=new Set(), attempts=new Map();
  // Keep OAuth access tokens only in this service's memory, scoped to the current Grochr login.
  const prune=()=>{
    const now=Date.now();
    for(const map of [states,connections,attempts]) for(const [key,value] of map)if(value.expires<=now)map.delete(key);
  };
  const sweep=setInterval(prune,60000);sweep.unref();
  const fail=(res,e)=>{console.warn('Kroger request:',e.phase||'internal',e.status||500);return res.status(e.status===429?429:502).json({error:e.status===429?'Kroger request limit reached. Try later.':'Kroger '+(e.phase||'service')+' unavailable. No sample prices substituted.'});};
  const wrap=fn=>async(req,res)=>{try{if(!client.configured)return res.status(503).json({error:'Kroger API is not configured'});prune();await fn(req,res);}catch(e){fail(res,e);}};
  const limit=(req,res,next)=>{
    prune();const key=authSession(req),count=attempts.get(key)||{value:0,expires:Date.now()+60000};
    if(++count.value>40)return res.status(429).json({error:'Please wait before trying again.'});
    attempts.set(key,count);next();
  };
  // This callback must precede the normal bearer-auth middleware. The expiring state is the one-time credential.
  app.get('/api/kroger/callback',async(req,res)=>{
    prune();
    const state=typeof req.query.state==='string'&&/^[a-f0-9]{64}$/.test(req.query.state)?sha(req.query.state):'';
    const record=states.get(state);states.delete(state);
    if(!record)return res.status(400).type('text').send('Invalid or expired Kroger authorization. Return to Grochr and start again.');
    if(req.query.error||typeof req.query.code!=='string'||!req.query.code||req.query.code.length>2048)return res.status(400).type('text').send('Kroger connection was not completed. Return to Grochr.');
    try{
      const session=await db.query('SELECT 1 FROM sessions WHERE token_hash=$1 AND customer_id=$2 AND expires_at>now()',[record.session,record.customer]);
      if(!session.rowCount)return res.status(401).type('text').send('Grochr login expired. Start again.');
      const access=await client.exchange(req.query.code);connections.set(record.session,access);
      return res.type('text').send('Kroger account connected. Return to your Grochr tab and select Check connection. No groceries have been ordered.');
    }catch(e){console.warn('Kroger authorization:',e.phase||'internal',e.status||500);return res.status(502).type('text').send('Kroger authorization failed. Return to Grochr and try again.');}
  });
  app.get('/api/kroger/status',authMiddleware,limit,(req,res)=>{
    const connected=connections.get(authSession(req))?.expires>Date.now();
    res.json({configured:client.configured,environment:client.mode||null,connected:Boolean(connected)});
  });
  app.get('/api/kroger/catalog-status',(req,res)=>res.json({configured:client.configured,environment:client.mode||null}));
  app.get('/api/kroger/locations',...catalogMiddleware,wrap(async(req,res)=>{
    if(typeof req.query.zip!=='string'||!/^\d{5}$/.test(req.query.zip))return res.status(400).json({error:'Enter a five-digit US ZIP code'});
    res.json({environment:client.mode,locations:await client.locations(req.query.zip)});
  }));
  app.get('/api/kroger/products',...catalogMiddleware,wrap(async(req,res)=>{
    const {location,term}=req.query;
    if(typeof location!=='string'||!/^\d{6,12}$/.test(location)||typeof term!=='string'||!term.trim()||term.length>100)return res.status(400).json({error:'Select a store and enter a product name'});
    res.json({environment:client.mode,products:await client.products(location,term.trim())});
  }));
  app.post('/api/kroger/authorize',authMiddleware,limit,wrap(async(req,res)=>{
    const session=authSession(req),state=randomBytes(32).toString('hex');
    for(const [key,record] of states)if(record.session===session)states.delete(key);
    states.set(sha(state),{session,customer:req.customer,expires:Date.now()+10*60*1000});
    res.json({url:client.authorizationUrl(state)});
  }));
  app.post('/api/kroger/disconnect',authMiddleware,limit,(req,res)=>{
    const session=authSession(req);connections.delete(session);
    for(const [key,value] of states)if(value.session===session)states.delete(key);
    res.json({connected:false});
  });
  app.put('/api/kroger/cart',authMiddleware,limit,wrap(async(req,res)=>{
    const key=authSession(req),connection=connections.get(key),items=req.body?.items;
    if((client.mode==='production'||req.body?.environment!==undefined)&&req.body?.environment!==client.mode)return res.status(409).json({error:'The Kroger environment changed. Refresh Grochr, review your list, and reconnect before sending items.'});
    if(!connection||connection.expires<=Date.now())return res.status(401).json({error:'Connect your Kroger account again'});
    if(!Array.isArray(items)||items.length<1||items.length>50||items.some(x=>!x||typeof x.upc!=='string'||!/^\d{13}$/.test(x.upc)||!Number.isInteger(x.quantity)||x.quantity<1||x.quantity>99||!['PICKUP','DELIVERY'].includes(x.modality))||new Set(items.map(x=>x.upc)).size!==items.length)return res.status(400).json({error:'Invalid Kroger cart items'});
    if(sending.has(key))return res.status(409).json({error:'A cart submission is already in progress'});
    sending.add(key);
    try{await client.add(connection.value,items.map(({upc,quantity,modality})=>({upc,quantity,modality})));res.json({ok:true,environment:client.mode});}
    catch(e){if(e.status===401)connections.delete(key);console.warn('Kroger cart:',e.phase||'internal',e.status||500);res.status(502).json({error:'Cart transfer was not confirmed. Check your Kroger cart before retrying to avoid duplicates.'});}
    finally{sending.delete(key);}
  }));
}

export async function checkKroger(client=createKroger()) {
  const label='Kroger '+(client.mode||'unconfigured');
  if(!client.configured){console.info(label+' check: not configured');return;}
  // Read-only startup verification; no OAuth customer login, cart writes or payments.
  const zip=client.mode==='production'?'93701':'45202';
  if(client.mode==='production'){
    try{await client.verifyCredentials();console.info(label+': unscoped credential token OK');}
    catch(e){console.warn(label+': unscoped credential token failed',e.status||500,e.oauthCode||'no recognized OAuth error code');}
  }
  try{const stores=await client.locations(zip);
    console.info(label+': locations OK for '+zip+'; returned '+stores.length);
    if(stores.length){const products=await client.products(stores[0].id,'milk');console.info(label+': products OK; returned '+products.length+' ('+products.filter(p=>p.price!==null).length+' priced)');}
  }catch(e){console.warn(label+' scoped check:',e.phase||'internal',e.status||500,e.oauthCode||'no recognized OAuth error code');}
}

export async function checkConfiguredKroger(env=process.env) {
  await checkKroger(createKroger(env));
  // When certification remains active, verify the separately stored production credentials
  // with read-only calls before allowing the storefront to switch.
  if(env.KROGER_ENVIRONMENT==='certification'&&env.KROGER_PRODUCTION_CLIENT_ID&&env.KROGER_PRODUCTION_CLIENT_SECRET){
    console.info('Kroger production credential diagnostics: same ID as certification='+String(env.KROGER_PRODUCTION_CLIENT_ID.trim()===env.KROGER_CLIENT_ID?.trim())+'; same secret as certification='+String(env.KROGER_PRODUCTION_CLIENT_SECRET.trim()===env.KROGER_CLIENT_SECRET?.trim())+'; leading/trailing whitespace='+String(env.KROGER_PRODUCTION_CLIENT_ID.trim()!==env.KROGER_PRODUCTION_CLIENT_ID||env.KROGER_PRODUCTION_CLIENT_SECRET.trim()!==env.KROGER_PRODUCTION_CLIENT_SECRET)+'; surrounding quotes='+String(/^["\']|["\']$/.test(env.KROGER_PRODUCTION_CLIENT_ID.trim())||/^["\']|["\']$/.test(env.KROGER_PRODUCTION_CLIENT_SECRET.trim())));
    await checkKroger(createKroger({...env,KROGER_ENVIRONMENT:'production'}));
  }
}
