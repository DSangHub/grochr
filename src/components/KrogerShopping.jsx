import React,{useState,useEffect,useRef} from 'react';
import {krogerApi} from '../api.js';

const money=n=>typeof n==='number'?'$'+n.toFixed(2):'Price unavailable';

export default function KrogerShopping({account,accountId,onSignIn}){
  const [config,setConfig]=useState(null),[zip,setZip]=useState(''),[stores,setStores]=useState([]),[location,setLocation]=useState(''),[term,setTerm]=useState('milk'),[products,setProducts]=useState([]),[selected,setSelected]=useState([]),[mode,setMode]=useState('PICKUP'),[authUrl,setAuthUrl]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('Enter a five-digit US ZIP code to find stores.'),[cartMessage,setCartMessage]=useState('');
  const lock=useRef(false),previousAccount=useRef(accountId);
  useEffect(()=>{if(previousAccount.current&&previousAccount.current!==accountId)setSelected([]);previousAccount.current=accountId;setAuthUrl('');setConfig(old=>old?{...old,connected:false}:null);setCartMessage('');},[accountId]);
  useEffect(()=>{let active=true;(account?krogerApi.status():krogerApi.catalogStatus()).then(s=>active&&setConfig(s)).catch(e=>active&&setCartMessage(e.message));return()=>{active=false;};},[account,accountId]);
  async function run(fn,feedback=setMessage){if(lock.current)return;lock.current=true;setBusy(true);feedback('Working…');try{await fn();}catch(e){feedback(e.message);}finally{lock.current=false;setBusy(false);}}
  async function findStores(e,overrideZip){e?.preventDefault();const code=overrideZip||zip;if(!/^\d{5}$/.test(code)){setMessage('Please enter a valid five-digit ZIP code.');return;}setZip(code);await run(async()=>{setStores([]);setLocation('');setProducts([]);setSelected([]);const data=await krogerApi.locations(code);setConfig(old=>({...old,configured:true,environment:data.environment}));setStores(data.locations);setLocation(data.locations[0]?.id||'');setMessage(data.locations.length?data.locations.length+' stores found near '+code+'. Select a store and search groceries.':'No Kroger family stores returned for '+code+' within 25 miles in the '+data.environment+' environment. Try another ZIP or the certification example.');});}
  async function search(e){e.preventDefault();if(!location||!term.trim()){setMessage('Select a store and enter a grocery name.');return;}await run(async()=>{setProducts([]);const data=await krogerApi.products(location,term);setProducts(data.products);setMessage(data.products.length?data.products.length+' products found. Select items to build your Kroger list.':'No products returned for this store and search. Try another grocery.');});}
  function add(p){setSelected(old=>old.some(x=>x.upc===p.upc)?old.map(x=>x.upc===p.upc?{...x,qty:Math.min(99,x.qty+1)}:x):[...old,{...p,qty:1}]);}
  const total=selected.reduce((sum,p)=>sum+(p.price??0)*p.qty,0),unknown=selected.some(p=>p.price===null);
  const enabled=config?.configured===true;
  return <section className="budget-section" aria-labelledby="kroger-title"><div>
    <h2 id="kroger-title">Find Kroger family groceries</h2>
    <p>Enter a ZIP code and search nearby Kroger family stores. No sign-in needed to see products and prices.</p>
    <p><strong>{config?.environment==='production'?'Production catalog':'Certification — test environment'}</strong></p>
    <small>Certification results are test data, not guaranteed retail prices. Kroger confirms final price, availability, fulfillment and payment. This section is separate from the demo Unified Cart.</small>
    {config&&!enabled&&<p>Kroger connection is not configured yet.</p>}
      <form onSubmit={findStores} noValidate><label>US ZIP code<input inputMode="numeric" autoComplete="postal-code" value={zip} maxLength={5} onChange={e=>{setZip(e.target.value.replace(/\D/g,''));setMessage('Enter a five-digit ZIP code, then select Find nearby stores.');}} placeholder="Enter ZIP code" disabled={busy}/></label><button type="submit" disabled={busy}>{busy?'Please wait…':'Find nearby stores'}</button></form>
      {config?.environment!=='production'&&<p><button type="button" disabled={busy} onClick={()=>findStores(null,'45202')}>Try certification ZIP 45202</button></p>}
      {!!stores.length&&<form onSubmit={search} noValidate><label>Store<select value={location} disabled={busy} onChange={e=>{setLocation(e.target.value);setProducts([]);setSelected([]);}}>{stores.map(s=><option key={s.id} value={s.id}>{s.name} — {s.address}</option>)}</select></label><label>Search groceries<input maxLength={100} value={term} disabled={busy} onChange={e=>setTerm(e.target.value)} required/></label><button type="submit" disabled={busy}>Search products</button></form>}
      <p role="status" aria-live="polite" style={{fontWeight:600}}>{message}</p>
    </div><div className="budget-editor">
      <h3>Store products</h3>
      {!products.length&&<p>Choose a nearby store and search for a product.</p>}
      <div className="budget-list">{products.map(p=><div className="budget-row" key={p.upc}><div>{p.image&&<img src={p.image} alt="" width="48" height="48" loading="lazy" style={{objectFit:'contain'}}/>}<strong>{p.name}</strong><small>{p.size} {p.brand}</small></div><div><strong>{money(p.price)}</strong>{p.regular!==null&&p.price!==null&&p.regular>p.price&&<small>Regular {money(p.regular)}</small>}</div><button disabled={busy||selected.length>=50&&!selected.some(x=>x.upc===p.upc)} onClick={()=>add(p)}>Add</button></div>)}</div>
      <h3>Selected Kroger groceries</h3>
      {!selected.length&&<small>No items selected.</small>}
      {selected.map(p=><div className="budget-row" key={p.upc}><span>{p.name}<small>{money(p.price)}</small></span><input type="number" min="1" max="99" aria-label={'Quantity of '+p.name} value={p.qty} disabled={busy} onChange={e=>setSelected(old=>old.map(x=>x.upc===p.upc?{...x,qty:Math.max(1,Math.min(99,Math.trunc(Number(e.target.value)||1)))}:x))}/><button disabled={busy} onClick={()=>setSelected(old=>old.filter(x=>x.upc!==p.upc))}>Remove</button></div>)}
      {!!selected.length&&<p>Estimated subtotal {unknown?'of priced items ':''}<strong>{money(total)}</strong> {unknown&&'(some prices unavailable)'}</p>}
      {!account&&<p><button type="button" className="weekly-order" onClick={onSignIn}>Sign in to connect Kroger and transfer items</button></p>}
      {account&&enabled&&<>
      <label>Fulfillment preference<select value={mode} onChange={e=>setMode(e.target.value)} disabled={busy}><option value="PICKUP">Pickup</option><option value="DELIVERY">Delivery (subject to eligibility)</option></select></label>
      <p>{config.connected?'Kroger account connected':'Connect a Kroger account before transferring items.'}</p>
      {config.connected?<button disabled={busy} onClick={()=>run(async()=>{await krogerApi.disconnect();setAuthUrl('');setConfig(await krogerApi.status());setCartMessage('Kroger account disconnected.');},setCartMessage)}>Disconnect Kroger</button>:<><button disabled={busy} onClick={()=>run(async()=>{setAuthUrl((await krogerApi.authorize()).url);setCartMessage('Kroger sign-in is ready. Select Open Kroger sign-in below.');},setCartMessage)}>Connect Kroger account</button>{authUrl&&<p><a className="weekly-order" style={{display:"inline-block",padding:"10px 14px",background:"#247a42",color:"white",borderRadius:8}} href={authUrl} target="_blank" rel="noopener noreferrer">Open Kroger sign-in in a new tab</a></p>}<p><button disabled={busy} onClick={()=>run(async()=>{const s=await krogerApi.status();setConfig(s);if(s.connected)setAuthUrl('');setCartMessage(s.connected?'Kroger account connected.':'Connection not completed yet. Open Kroger sign-in and approve access.');},setCartMessage)}>Check connection</button></p></>}
      <button className="weekly-order" disabled={!config.connected||busy||!selected.length} onClick={()=>run(async()=>{if(!window.confirm('Add these '+selected.reduce((s,p)=>s+p.qty,0)+' items to your Kroger '+(config.environment==='certification'?'test ':'')+'cart? No payment or delivery order will be placed.')){setCartMessage('Cart transfer canceled.');return;}await krogerApi.cart(selected.map(p=>({upc:p.upc,quantity:p.qty,modality:mode})));setSelected([]);setCartMessage('Items added to your Kroger cart. No order placed. Review and complete purchases directly with Kroger when production access is available.');},setCartMessage)}>Send selected items to Kroger {config.environment==='certification'?'test ':''}cart</button>
      <small>Cart transfer requires your approval. It does not buy groceries or place a delivery order.</small></>}
      <p role="status" aria-live="polite">{cartMessage}</p>
    </div></section>;
}
