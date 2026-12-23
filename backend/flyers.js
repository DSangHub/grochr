import express from 'express';
import {rateLimit} from 'express-rate-limit';

import {currentDate,validateMetadata,validateFile,cleanOffers,extractOffers} from './flyer-extraction.js';
export async function mountFlyers(app,db,requireCustomer){
 await db.query(`CREATE TABLE IF NOT EXISTS grocery_flyers(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 retailer text NOT NULL CHECK(retailer IN ('Vons','Vallarta','Save Mart')),
 zips text[] NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL,
 uploader bigint NOT NULL REFERENCES customers(id),
 state text NOT NULL CHECK(state IN ('processing','draft','published','archived','failed')),
 offers jsonb NOT NULL DEFAULT '[]',
 source_mime text NOT NULL, source_file bytea NOT NULL,
 error_message text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz
 );
 CREATE INDEX IF NOT EXISTS grocery_flyers_zip ON grocery_flyers USING gin(zips);
 CREATE INDEX IF NOT EXISTS grocery_flyers_dates ON grocery_flyers(state,starts_on,ends_on);`);
 const columns="id,retailer,zips,starts_on::text AS start,ends_on::text AS end,state,offers,error_message,created_at,updated_at,published_at,source_mime";
 const configuredEmail=(process.env.FLYER_ADMIN_EMAIL||'').trim().toLowerCase();
 const adminAccount=configuredEmail?await db.query('SELECT id FROM customers WHERE email=$1',[configuredEmail]):null;
 const adminId=adminAccount?.rows[0]?.id||null;
 console.log('Flyers database ready; admin account '+(adminId?'found':'not enabled')+'; OpenAI key '+(process.env.OPENAI_API_KEY?'configured':'missing'));
 const publicLimit=rateLimit({windowMs:5*60*1000,limit:60,standardHeaders:'draft-8',legacyHeaders:false});
 app.get('/api/flyers/offers',publicLimit,async(req,res)=>{
  const zip=req.query.zip;
  if(typeof zip!=='string'||!/^\d{5}$/.test(zip))return res.status(400).json({error:'Enter a valid five-digit ZIP code.'});
  const r=await db.query("SELECT id,retailer,starts_on::text AS start,ends_on::text AS end,offers FROM grocery_flyers WHERE state='published' AND zips @> ARRAY[$1]::text[] AND starts_on <= $2::date AND ends_on >= $2::date ORDER BY published_at DESC,id DESC LIMIT 30",[zip,currentDate()]);
  // No uploads, user data or unpublished drafts are exposed publicly.
  res.json({flyers:r.rows});
 });
 async function admin(req,res,next){
  if(!adminId)return res.status(403).json({error:'Flyer administration is not configured. Contact Grochr support.'});
  if(String(req.customer)!==String(adminId))return res.status(403).json({error:'This account is not authorized to manage flyers.'});
  next();
 }
 const router=express.Router();
 router.use(requireCustomer,admin);
 router.get('/status',(req,res)=>res.json({authorized:true,aiConfigured:Boolean(process.env.OPENAI_API_KEY)}));
 router.get('/',async(req,res)=>{const r=await db.query(`SELECT ${columns} FROM grocery_flyers ORDER BY id DESC LIMIT 100`);res.json({flyers:r.rows});});
 router.get('/:id/source',async(req,res)=>{
  if(!/^\d{1,18}$/.test(req.params.id))return res.sendStatus(404);
  const r=await db.query('SELECT source_mime,source_file FROM grocery_flyers WHERE id=$1',[req.params.id]);
  if(!r.rowCount)return res.sendStatus(404);
  const f=r.rows[0];const ext={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[f.source_mime]||'bin';
  res.set('Content-Disposition','attachment; filename="grochr-flyer.'+ext+'"').type(f.source_mime).send(f.source_file);
 });
 router.post('/upload',express.json({limit:'4400kb'}),async(req,res)=>{
  if(!process.env.OPENAI_API_KEY)return res.status(503).json({error:'OpenAI key has not been configured on Railway.'});
  let meta,file;
  try{meta=validateMetadata(req.body);file=validateFile(req.body);}catch(e){return res.status(400).json({error:e.message});}
  // Serialize quota checks so parallel requests cannot bypass the cap.
  const client=await db.connect();let created;
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(71431820)');
   const cap=await client.query("SELECT count(*) AS n FROM grocery_flyers WHERE created_at > now()-interval '24 hours'");
   if(Number(cap.rows[0].n)>=20){await client.query('ROLLBACK');return res.status(429).json({error:'Daily limit of 20 flyer uploads reached.'});}
   const pending=await client.query("SELECT count(*) AS n FROM grocery_flyers WHERE state='processing' AND updated_at>now()-interval '5 minutes'");
   if(Number(pending.rows[0].n)>=2){await client.query('ROLLBACK');return res.status(429).json({error:'Two flyers are processing; wait for one to finish.'});}
   const r=await client.query("INSERT INTO grocery_flyers(retailer,zips,starts_on,ends_on,uploader,state,source_mime,source_file) VALUES($1,$2,$3,$4,$5,'processing',$6,$7) RETURNING id",[meta.retailer,meta.zips,meta.start,meta.end,req.customer,file.mime,file.buffer]);
   created=r.rows[0].id;await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  res.status(202).json({id:created,state:'processing'});
  void (async()=>{
   try{const offers=await extractOffers({...file,retailer:meta.retailer});await db.query("UPDATE grocery_flyers SET state='draft',offers=$2::jsonb,updated_at=now(),error_message=NULL WHERE id=$1 AND state='processing'",[created,JSON.stringify(offers)]);}
   catch(e){console.error('Flyer extraction failed',e.providerStatus||e.name);const msg=e.providerStatus===401?'OpenAI key authentication failed.':e.providerStatus===429?'OpenAI rate limit or billing quota reached.':e.providerStatus?'OpenAI request failed (HTTP '+e.providerStatus+').':'Extraction could not complete. Review the source and enter offers manually.';try{await db.query("UPDATE grocery_flyers SET state='failed',error_message=$2,updated_at=now() WHERE id=$1 AND state='processing'",[created,msg]);}catch{console.error('Flyer status update failed');}}
  })();
 });
 router.put('/:id',express.json({limit:'256kb'}),async(req,res)=>{
  if(!/^\d{1,18}$/.test(req.params.id))return res.sendStatus(404);
  const action=req.body?.action;
  if(!['save','publish','archive'].includes(action))return res.status(400).json({error:'Invalid action.'});
  if(action==='archive'){
   const r=await db.query("UPDATE grocery_flyers SET state='archived',updated_at=now() WHERE id=$1 AND state<>'archived' RETURNING id",[req.params.id]);
   return r.rowCount?res.json({ok:true}):res.status(409).json({error:'Flyer not found or already archived.'});
  }
  let meta,offers;
  try{meta=validateMetadata(req.body);offers=cleanOffers(req.body.offers,{publish:action==='publish'});if(action==='publish'&&req.body.confirmed!==true)throw Error('Confirm that you checked each offer against the flyer.');}catch(e){return res.status(400).json({error:e.message});}
  const state=action==='publish'?'published':'draft';
  const r=await db.query(`UPDATE grocery_flyers SET retailer=$2,zips=$3,starts_on=$4,ends_on=$5,offers=$6::jsonb,state=$7,updated_at=now(),published_at=CASE WHEN $7='published' THEN now() ELSE NULL END,error_message=NULL WHERE id=$1 AND (state IN ('draft','failed','published') OR (state='processing' AND updated_at < now()-interval '5 minutes')) RETURNING id`,[req.params.id,meta.retailer,meta.zips,meta.start,meta.end,JSON.stringify(offers),state]);
  res.status(r.rowCount?200:409).json(r.rowCount?{ok:true,state}:{error:'Flyer is processing or cannot be edited.'});
 });
 app.use('/api/flyers/admin',router);
}
