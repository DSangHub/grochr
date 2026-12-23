import {rateLimit} from 'express-rate-limit';
import {validateRequest,validateReady,validateDriver,pilotFee,laDate,textField} from './pickup-validation.js';

const statuses=['requested','quoted','accepted','assigned','driver_accepted','ready','in_progress','delivered','cancelled'];
const finalStates=['delivered','cancelled'];
const idValid=id=>/^\d{1,18}$/.test(String(id||''));
const promoStart=()=>process.env.PICKUP_PROMO_START||null;
const feeDetails=()=>({promotionDays:14,introFeeCents:995,promoStart:promoStart()});
function fail(res,e){return res.status(400).json({error:e.message});}
export async function mountPickup(app,db,requireCustomer){
 await db.query(`
 CREATE TABLE IF NOT EXISTS pickup_drivers(
 customer_id bigint PRIMARY KEY REFERENCES customers(id), phone text NOT NULL, city text NOT NULL, vehicle text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','suspended')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
 );
 CREATE TABLE IF NOT EXISTS pickup_requests(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, customer_id bigint NOT NULL REFERENCES customers(id),
 driver_id bigint REFERENCES pickup_drivers(customer_id), status text NOT NULL DEFAULT 'requested'
 CHECK(status IN ('requested','quoted','accepted','assigned','driver_accepted','ready','in_progress','delivered','cancelled')),
 stops jsonb NOT NULL, dropoff jsonb NOT NULL, phone text NOT NULL, service_date date NOT NULL, service_window text NOT NULL,
 fee_cents integer CHECK(fee_cents>=0 AND fee_cents<=10000), dispatch_note text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz
 );
 CREATE INDEX IF NOT EXISTS pickup_requests_customer_idx ON pickup_requests(customer_id,created_at DESC);
 CREATE INDEX IF NOT EXISTS pickup_requests_driver_idx ON pickup_requests(driver_id,status);
 `);
 const email=(process.env.FLYER_ADMIN_EMAIL||'').trim().toLowerCase();
 const r=email?await db.query('SELECT id FROM customers WHERE email=$1',[email]):null;
 const adminId=r?.rows[0]?.id||null;
 console.log('Multi-store pickup tables ready; dispatch admin '+(adminId?'found':'not enabled')+'; launch promotion '+(promoStart()?'configured':'not started'));
 const prefix='/api/pickup';
 const cap=rateLimit({windowMs:5*60*1000,limit:60,standardHeaders:'draft-8',legacyHeaders:false});
 app.get(prefix+'/config',cap,(req,res)=>res.json({cities:['Fresno','Clovis'],maxStops:3,...feeDetails(),paymentEnabled:false,dispatchEnabled:process.env.PICKUP_DISPATCH_ENABLED==='true'}));
 app.use(prefix,requireCustomer,cap);
 const project="id,customer_id,driver_id,status,stops,dropoff,phone,service_date::text AS date,service_window AS window,fee_cents,dispatch_note,created_at,updated_at";
 const orderFields=project;
 const admin=(req,res,next)=>String(req.customer)===String(adminId)&&adminId?next():res.status(403).json({error:'Dispatch administrator access required.'});
 app.get(prefix+'/requests',async(req,res)=>{const r=await db.query(`SELECT ${orderFields} FROM pickup_requests WHERE customer_id=$1 ORDER BY id DESC LIMIT 50`,[req.customer]);res.json({requests:r.rows});});
 app.post(prefix+'/requests',async(req,res)=>{
  let p;try{p=validateRequest(req.body);}catch(e){return fail(res,e);}
  const client=await db.connect();try{
   await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock($1::bigint)',[req.customer]);
   const cnt=await client.query("SELECT count(*) AS n FROM pickup_requests WHERE customer_id=$1 AND status NOT IN ('delivered','cancelled')",[req.customer]);
   if(Number(cnt.rows[0].n)>=3){await client.query('ROLLBACK');return res.status(429).json({error:'You already have three active pickup requests.'});}
   const row=await client.query("INSERT INTO pickup_requests(customer_id,stops,dropoff,phone,service_date,service_window) VALUES($1,$2::jsonb,$3::jsonb,$4,$5,$6) RETURNING id,status",[req.customer,JSON.stringify(p.stops),JSON.stringify(p.dropoff),p.phone,p.date,p.window]);await client.query('COMMIT');res.status(201).json(row.rows[0]);
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 });
 app.post(prefix+'/requests/:id/action',async(req,res)=>{
  if(!idValid(req.params.id))return res.sendStatus(404);
  const action=req.body?.action;
  let result;
  if(action==='accept_quote'&&req.body?.confirmed===true){
   const fee=req.body.fee_cents;if(!Number.isInteger(fee))return res.status(400).json({error:'Confirm the exact delivery fee.'});
   result=await db.query("UPDATE pickup_requests SET status='accepted',updated_at=now() WHERE id=$1 AND customer_id=$2 AND status='quoted' AND fee_cents=$3 AND service_date >= $4::date RETURNING id",[req.params.id,req.customer,fee,laDate()]);
  }else if(action==='cancel'){
   result=await db.query("UPDATE pickup_requests SET status='cancelled',driver_id=NULL,updated_at=now() WHERE id=$1 AND customer_id=$2 AND status IN ('requested','quoted','accepted','assigned','driver_accepted') RETURNING id",[req.params.id,req.customer]);
  }else if(action==='ready'){
   const r=await db.query("SELECT stops FROM pickup_requests WHERE id=$1 AND customer_id=$2 AND status='driver_accepted' AND service_date >= $3::date",[req.params.id,req.customer,laDate()]);
   if(!r.rowCount)return res.status(409).json({error:'Wait for your assigned driver to accept the delivery.'});
   let stops;try{stops=validateReady(req.body,r.rows[0].stops);}catch(e){return fail(res,e);}
   result=await db.query("UPDATE pickup_requests SET status='ready',stops=$3::jsonb,updated_at=now() WHERE id=$1 AND customer_id=$2 AND status='driver_accepted' RETURNING id",[req.params.id,req.customer,JSON.stringify(stops)]);
  }else return res.status(400).json({error:'Invalid action or missing confirmation.'});
  res.status(result.rowCount?200:409).json(result.rowCount?{ok:true}:{error:'The request changed. Refresh and try again.'});
 });
 app.get(prefix+'/driver',async(req,res)=>{
  const r=await db.query("SELECT customer_id,city,vehicle,phone,status FROM pickup_drivers WHERE customer_id=$1",[req.customer]);const driver=r.rows[0]||null;
  let jobs=[];if(driver?.status==='approved'){
   const j=await db.query(`SELECT ${orderFields} FROM pickup_requests WHERE driver_id=$1 AND status IN ('assigned','driver_accepted','ready','in_progress') ORDER BY service_date,id`,[req.customer]);
   // Only an approved, assigned driver gets dispatch details. Before customer confirms pickup orders, share route ZIPs and store names, not precise addresses or contact info.
   jobs=j.rows.map(x=>['assigned','driver_accepted'].includes(x.status)?{id:x.id,status:x.status,stops:x.stops.map(s=>({retailer:s.storeName,city:s.city,zip:s.zip})),dropoff:{city:x.dropoff.city,zip:x.dropoff.zip},date:x.date,window:x.window}:x);
  }
  res.json({driver,jobs});
 });
 app.post(prefix+'/driver/apply',async(req,res)=>{
  let p;try{p=validateDriver(req.body);}catch(e){return fail(res,e);}
  const r=await db.query("INSERT INTO pickup_drivers(customer_id,phone,city,vehicle,status) VALUES($1,$2,$3,$4,'pending') ON CONFLICT(customer_id) DO NOTHING RETURNING status",[req.customer,p.phone,p.city,p.vehicle]);
  res.status(r.rowCount?201:409).json(r.rowCount?{status:'pending'}:{error:'You already have an application. Contact dispatch to update it.'});
 });
 app.post(prefix+'/driver/jobs/:id/action',async(req,res)=>{
  if(!idValid(req.params.id))return res.sendStatus(404);
  if(process.env.PICKUP_DISPATCH_ENABLED!=='true')return res.status(503).json({error:'Live dispatch is not yet enabled.'});
  const client=await db.connect();try{
   await client.query('BEGIN');
   const d=await client.query("SELECT status FROM pickup_drivers WHERE customer_id=$1 AND status='approved' FOR UPDATE",[req.customer]);
   if(!d.rowCount){await client.query('ROLLBACK');return res.status(403).json({error:'Approved driver required.'});}
   const q=await client.query("SELECT * FROM pickup_requests WHERE id=$1 AND driver_id=$2 FOR UPDATE",[req.params.id,req.customer]);
   const job=q.rows[0];if(!job){await client.query('ROLLBACK');return res.sendStatus(404);}
   const action=req.body?.action;let status=job.status,stops=job.stops,driver=req.customer;
   if(action==='accept'&&status==='assigned'&&new Date(job.service_date).toISOString().slice(0,10)>=laDate()){status='driver_accepted';}
   else if(action==='decline'&&status==='assigned'){status='accepted';driver=null;}
   else if(action==='picked'&&['ready','in_progress'].includes(status)&&req.body?.confirmed===true){
    const i=stops.findIndex(s=>!s.picked);if(i<0||i!==req.body?.stop){await client.query('ROLLBACK');return res.status(409).json({error:'Confirm the next pickup stop in the assigned route.'});}
    stops=stops.map((s,j)=>i===j?{...s,picked:true}:s);status='in_progress';
   }else if(action==='delivered'&&status==='in_progress'&&stops.every(s=>s.picked)&&req.body?.confirmed===true){status='delivered';}
   else{await client.query('ROLLBACK');return res.status(409).json({error:'This action is unavailable at the current stage.'});}
   await client.query("UPDATE pickup_requests SET status=$2,stops=$3::jsonb,driver_id=$4,updated_at=now(),delivered_at=CASE WHEN $2='delivered' THEN now() ELSE delivered_at END WHERE id=$1",[job.id,status,JSON.stringify(stops),driver]);await client.query('COMMIT');res.json({ok:true,status});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 });
 app.get(prefix+'/admin',admin,async(req,res)=>{
  const [requests,drivers]=await Promise.all([db.query(`SELECT ${orderFields},(SELECT name FROM customers WHERE id=pickup_requests.customer_id) AS customer_name FROM pickup_requests ORDER BY (status IN ('delivered','cancelled')),id DESC LIMIT 100`),db.query("SELECT d.*,c.name,c.email FROM pickup_drivers d JOIN customers c ON c.id=d.customer_id ORDER BY d.created_at DESC LIMIT 100")]);
  res.json({requests:requests.rows,drivers:drivers.rows,dispatchEnabled:process.env.PICKUP_DISPATCH_ENABLED==='true',...feeDetails()});
 });
 app.post(prefix+'/admin/drivers/:id',admin,async(req,res)=>{
  if(!idValid(req.params.id)||!['approved','suspended'].includes(req.body?.status)||req.body?.confirmed!==true)return res.status(400).json({error:'Confirm driver review and choose approval or suspension.'});
  const r=await db.query("UPDATE pickup_drivers SET status=$2,updated_at=now() WHERE customer_id=$1 AND ($2='approved' OR NOT EXISTS(SELECT 1 FROM pickup_requests WHERE driver_id=$1 AND status IN ('assigned','driver_accepted','ready','in_progress'))) RETURNING status",[req.params.id,req.body.status]);res.status(r.rowCount?200:404).json(r.rowCount?{ok:true}:{error:'Driver not found.'});
 });
 app.post(prefix+'/admin/requests/:id',admin,async(req,res)=>{
  if(!idValid(req.params.id))return res.sendStatus(404);
  const a=req.body?.action;let r;
  if(a==='quote'){
   const q=await db.query('SELECT service_date::text AS date FROM pickup_requests WHERE id=$1',[req.params.id]);
   if(!q.rowCount)return res.status(404).json({error:'Request not found.'});
   let cents,note;try{cents=pilotFee(q.rows[0].date,promoStart());note=req.body.note?textField(req.body.note,1,300,'dispatch note'):'';if(req.body.confirmed!==true)throw Error('Verify addresses, route feasibility and the single fee before quoting.');}catch(e){return fail(res,e);}
   r=await db.query("UPDATE pickup_requests SET status='quoted',fee_cents=$2,dispatch_note=$3,updated_at=now() WHERE id=$1 AND status IN ('requested','quoted') AND service_date >= $4::date RETURNING id",[req.params.id,cents,note,laDate()]);
  }else if(a==='assign'){
   if(process.env.PICKUP_DISPATCH_ENABLED!=='true')return res.status(503).json({error:'Pilot dispatch must be enabled after operational review.'});
   if(!idValid(req.body.driver_id)||req.body.confirmed!==true)return res.status(400).json({error:'Confirm driver availability, insurance, grocery handling and fee arrangements.'});
   // Lock the driver before the job to match driver actions and prevent overlapping active assignments.
   const client=await db.connect();
   try{
    await client.query('BEGIN');
    const d=await client.query("SELECT 1 FROM pickup_drivers WHERE customer_id=$1 AND status='approved' FOR UPDATE",[req.body.driver_id]);
    if(!d.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Choose an approved driver.'});}
    const j=await client.query("SELECT 1 FROM pickup_requests WHERE driver_id=$1 AND status IN ('assigned','driver_accepted','ready','in_progress')",[req.body.driver_id]);
    if(j.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Driver already has an active job.'});}
    r=await client.query("UPDATE pickup_requests SET driver_id=$2,status='assigned',updated_at=now() WHERE id=$1 AND status='accepted' AND customer_id<>$2 AND service_date >= $3::date RETURNING id",[req.params.id,req.body.driver_id,laDate()]);await client.query('COMMIT');
   }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }else if(a==='cancel'&&req.body.confirmed===true){
   r=await db.query("UPDATE pickup_requests SET status='cancelled',driver_id=NULL,updated_at=now() WHERE id=$1 AND status NOT IN ('delivered','cancelled','in_progress') RETURNING id",[req.params.id]);
  }else return res.status(400).json({error:'Invalid action.'});
  res.status(r.rowCount?200:409).json(r.rowCount?{ok:true}:{error:'Request changed or is not eligible for this action.'});
 });
}
