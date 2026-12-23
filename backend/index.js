import express from 'express';
import {mountFlyers} from './flyers.js';
import {mountPickup} from './pickup.js';
import {mountKroger,checkConfiguredKroger} from './kroger.js';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import pg from 'pg';
import {randomBytes,createHash,scrypt as scryptCb,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(scryptCb);
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required');
const db=new pg.Pool({connectionString:process.env.DATABASE_URL,max:5});
await db.query(`
CREATE TABLE IF NOT EXISTS customers(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,email text UNIQUE NOT NULL,name text NOT NULL,password_hash text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions(token_hash text PRIMARY KEY,customer_id bigint NOT NULL REFERENCES customers(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS weekly_essentials(customer_id bigint PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,items jsonb NOT NULL DEFAULT '[]',updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS carts(customer_id bigint PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,items jsonb NOT NULL DEFAULT '[]',updated_at timestamptz DEFAULT now());
`);
const app=express();app.set('trust proxy',1);app.use(helmet());app.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
const hash=t=>createHash('sha256').update(t).digest('hex');
const limiter=rateLimit({windowMs:15*60*1000,limit:20});
await mountFlyers(app,db,requireCustomer);
app.use(express.json({limit:'32kb'}));
await mountPickup(app,db,requireCustomer);
app.get('/health',async(req,res)=>{await db.query('SELECT 1');res.json({ok:true,database:'connected'});});
app.use('/api/auth',limiter);
async function session(res,user){const token=randomBytes(32).toString('hex');await db.query("INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",[hash(token),user.id]);res.json({token,user:{id:user.id,name:user.name,email:user.email}});}
app.post('/api/auth/register',async(req,res)=>{const {email,password,name}=req.body||{};if(typeof email!=='string'||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof password!=='string'||password.length<12||password.length>128||typeof name!=='string'||!name.trim()||name.length>100)return res.status(400).json({error:'Valid name, email and password of 12–128 characters required'});const salt=randomBytes(16).toString('hex');const digest=(await scrypt(password,salt,64)).toString('hex');const r=await db.query('INSERT INTO customers(email,name,password_hash) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id,email,name',[email.trim().toLowerCase(),name.trim(),salt+':'+digest]);if(!r.rowCount)return res.status(409).json({error:'Account cannot be created'});await session(res,r.rows[0]);});
app.post('/api/auth/login',async(req,res)=>{const {email,password}=req.body||{};if(typeof email!=='string'||email.length>254||typeof password!=='string'||password.length>128)return res.status(401).json({error:'Invalid credentials'});const r=await db.query('SELECT * FROM customers WHERE email=$1',[email.trim().toLowerCase()]);const u=r.rows[0];const [salt,digest]=(u?.password_hash||'00000000000000000000000000000000:'+ '0'.repeat(128)).split(':');const actual=await scrypt(password,salt,64);if(!timingSafeEqual(actual,Buffer.from(digest,'hex'))||!u)return res.status(401).json({error:'Invalid credentials'});await session(res,u);});
async function requireCustomer(req,res,next){const t=req.get('authorization')||'';if(!/^Bearer [a-f0-9]{64}$/.test(t))return res.status(401).json({error:'Sign in required'});const r=await db.query('SELECT customer_id FROM sessions WHERE token_hash=$1 AND expires_at>now()',[hash(t.slice(7))]);if(!r.rowCount)return res.status(401).json({error:'Session expired'});req.customer=r.rows[0].customer_id;next();}
// Locations and products are read-only; protect the provider quota even for guests.
const catalogIpLimit=rateLimit({windowMs:5*60*1000,limit:30,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many grocery searches. Please try again in five minutes.'}});
const catalogDailyLimit=rateLimit({windowMs:24*60*60*1000,limit:750,keyGenerator:()=> 'kroger-catalog',standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Today’s grocery search limit has been reached. Please try again later.'}});
mountKroger(app,db,requireCustomer,undefined,[catalogIpLimit,catalogDailyLimit]);
app.use('/api',requireCustomer);
app.post('/api/auth/logout',async(req,res)=>{await db.query('DELETE FROM sessions WHERE token_hash=$1',[hash(req.get('authorization').slice(7))]);res.json({ok:true});});
for(const [path,table] of [['weekly','weekly_essentials'],['cart','carts']]){
app.get('/api/'+path,async(req,res)=>{const r=await db.query('SELECT items FROM '+table+' WHERE customer_id=$1',[req.customer]);res.json({items:r.rows[0]?.items||[]});});
app.put('/api/'+path,async(req,res)=>{const items=req.body?.items;if(!Array.isArray(items)||items.length>100||items.some(x=>!x||typeof x.name!=='string'||!x.name.trim()||x.name.length>150||!Number.isInteger(x.qty)||x.qty<1||x.qty>99))return res.status(400).json({error:'Invalid items'});if(table==='carts'&&items.some(x=>!Number.isInteger(x.productId)||x.productId<1))return res.status(400).json({error:'Invalid product ID'});const clean=items.map(({name,qty,productId})=>({name:name.trim(),qty,...(table==='carts'?{productId}:{})}));await db.query('INSERT INTO '+table+'(customer_id,items) VALUES($1,$2::jsonb) ON CONFLICT(customer_id) DO UPDATE SET items=EXCLUDED.items,updated_at=now()',[req.customer,JSON.stringify(clean)]);res.json({items:clean});});}
app.post('/api/orders/checkout',(req,res)=>res.status(503).json({error:'Live checkout disabled'}));
app.use((err,req,res,next)=>{if(err.status===413)return res.status(413).json({error:'Upload too large. Use a smaller file.'});if(err.status===400)return res.status(400).json({error:'Invalid request.'});console.error('Request failed',err.code||err.name);res.status(500).json({error:'Server error'});});
app.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>{void checkConfiguredKroger();});

