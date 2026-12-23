// Local demonstration only. No live prices, accounts, payments or dispatch.
const stores=[{id:1,name:'Demo Market A'},{id:2,name:'Demo Market B'},{id:3,name:'Demo Market C'}];
const items=[['Chicken breast','Meat','1 lb',5.49],['Milk','Dairy','1 gal',3.99],['Apples','Produce','1 lb',1.79],['Bread','Bakery','1 loaf',2.99],['Coffee','Pantry','12 oz',7.49]];
items.push(...[["Avocados","Produce","1 each",1.49],["Bananas","Produce","1 lb",0.69],["Beans","Pantry","15 oz",1.29],["Broccoli","Produce","1 lb",1.99],["Butter","Dairy","1 lb",4.49],["Carrots","Produce","1 lb",1.29],["Cereal","Pantry","12 oz",3.99],["Cheese","Dairy","8 oz",2.99],["Cucumbers","Produce","1 each",0.89],["Dates","Produce","8 oz",4.49],["Eggs","Dairy","12 count",3.99],["Flour","Pantry","5 lb",3.49],["Grapes","Produce","1 lb",2.99],["Ground beef","Meat","1 lb",5.99],["Honey","Pantry","12 oz",4.99],["Ice cream","Dairy","48 oz",4.49],["Jam","Pantry","12 oz",2.99],["Kale","Produce","1 bunch",1.99],["Lettuce","Produce","1 head",1.79],["Lentils","Pantry","1 lb",1.99],["Mushrooms","Produce","8 oz",2.49],["Nuts","Pantry","8 oz",4.99],["Oats","Pantry","18 oz",2.99],["Onions","Produce","1 lb",1.19],["Orange juice","Dairy","52 oz",3.99],["Oranges","Produce","1 lb",1.49],["Pasta","Pantry","1 lb",1.49],["Peanut butter","Pantry","16 oz",2.99],["Potatoes","Produce","5 lb",3.99],["Quinoa","Pantry","1 lb",4.49],["Rice","Pantry","2 lb",2.99],["Salmon","Meat","1 lb",9.99],["Spinach","Produce","8 oz",2.99],["Sugar","Pantry","4 lb",3.49],["Tomatoes","Produce","1 lb",1.99],["Tuna","Pantry","5 oz",1.49],["Udon noodles","Pantry","8 oz",2.49],["Vegetable oil","Pantry","48 oz",4.49],["Water","Pantry","1 gal",1.49],["Watermelon","Produce","1 each",5.99],["Yogurt","Dairy","32 oz",3.99],["Zucchini","Produce","1 lb",1.79]]);
const products=items.flatMap(([name,category,size,price],i)=>stores.map((s,j)=>({id:i*3+j+1,name,category,size,brand:'Sample',price:Math.round((price+j*.35)*100)/100,unit_price:Math.round((price+j*.35)*100)/100,unit_label:'per '+size,store_name:s.name,store_id:s.id,image_url:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160"><rect width="320" height="160" fill="#e8f5e9"/><text x="160" y="85" text-anchor="middle" font-size="20" fill="#24552a">'+name+'</text></svg>')})));
let cart=[];
let token='';export const setToken=t=>{token=t==='demo'?'':t;cart=[];};export const clearToken=()=>{token='';cart=[];};export const signedIn=()=>Boolean(token);
async function request(path,method='GET',body){let r;try{r=await fetch('/api/account/'+path,{method,signal:AbortSignal.timeout(30000),headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});}catch(e){throw Error(e.name==='TimeoutError'?'The service took too long to respond. Try again.':'Unable to reach Grochr. Check your internet connection and try again.');}const data=await r.json().catch(()=>null);if(!r.ok)throw Error(data?.error||'Account service unavailable (HTTP '+r.status+')');if(!data)throw Error('Grochr returned an unexpected response. Refresh and try again.');return data;}
async function loadCart(){if(token){const data=await request('cart');cart=data.items.map(x=>{const p=products.find(p=>p.id===x.productId);return p?{...p,qty:x.qty}:null;}).filter(Boolean);}}
async function saveCart(){if(token)await request('cart','PUT',{items:cart.map(x=>({name:x.name,qty:x.qty,productId:x.id}))});}

const unavailable=async()=>{throw new Error('Live accounts are not connected. Continue as guest to explore the demo.');};
const cartData=()=>({items:cart.map(x=>({...x})),subtotal:cart.reduce((s,x)=>s+x.price*x.qty,0)});
export const api={stores:async()=>stores,guestLogin:async()=>({token:'demo',user:{name:'Demo guest'}}),login:(email,password)=>request('auth/login','POST',{email,password}),register:(email,password,name)=>request('auth/register','POST',{email,password,name}),logout:()=>request('auth/logout','POST'),weekly:()=>request('weekly'),saveWeekly:items=>request('weekly','PUT',{items}),products:async({q='',category='',storeId=''}={})=>products.filter(p=>p.name.toLowerCase().includes(q.toLowerCase())&&(!category||p.category===category)&&(!storeId||String(p.store_id)===String(storeId))),cart:async()=>{await loadCart();return cartData();},addToCart:async(id,qty)=>{await loadCart();const p=products.find(x=>x.id===id);if(!p)return;const row=cart.find(x=>x.id===id);if(row)row.qty+=qty;else cart.push({...p,qty});await saveCart();},updateCartItem:async(id,qty)=>{await loadCart();if(qty<=0)cart=cart.filter(x=>x.id!==id);else{const row=cart.find(x=>x.id===id);if(row)row.qty=qty;}await saveCart();},removeCartItem:async(id)=>{await loadCart();cart=cart.filter(x=>x.id!==id);await saveCart();},quoteOrder:async()=>{await loadCart();const subtotal=cartData().subtotal;const groups=stores.filter(s=>cart.some(x=>x.store_id===s.id)).map(store=>{const quotes=['Uber Direct','DoorDash Drive','Instacart'].map((partner,i)=>({partner,fee:5+i*2,etaMin:30+i*10,distanceKm:3}));return {store,quotes,best:quotes[0]};});const deliveryTotal=groups.length*5;return {stores:groups,subtotal,deliveryTotal,total:subtotal+deliveryTotal};},checkout:async()=>{throw new Error('Demo only: no payment or delivery order was submitted.');}};

export const krogerApi={catalogStatus:()=>request('kroger/catalog-status'),status:()=>request('kroger/status'),locations:zip=>request('kroger/locations?'+new URLSearchParams({zip})),products:(location,term)=>request('kroger/products?'+new URLSearchParams({location,term})),authorize:()=>request('kroger/authorize','POST'),disconnect:()=>request('kroger/disconnect','POST'),cart:(items,environment)=>request('kroger/cart','PUT',{items,environment})};


export const flyerApi={
 offers:zip=>request('flyers/offers?'+new URLSearchParams({zip})),
 status:()=>request('flyers/admin/status'),
 list:()=>request('flyers/admin'),
 upload:body=>request('flyers/admin/upload','POST',body),
 update:(id,body)=>request('flyers/admin/'+encodeURIComponent(id),'PUT',body),
 source:async id=>{
  const r=await fetch('/api/account/flyers/admin/'+encodeURIComponent(id)+'/source',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error('Unable to download source flyer.');
  return r.blob();
 }
};

export const pickupApi={
 config:()=>request('pickup/config'),
 requests:()=>request('pickup/requests'),
 create:body=>request('pickup/requests','POST',body),
 customerAction:(id,body)=>request('pickup/requests/'+encodeURIComponent(id)+'/action','POST',body),
 driver:()=>request('pickup/driver'),
 apply:body=>request('pickup/driver/apply','POST',body),
 driverAction:(id,body)=>request('pickup/driver/jobs/'+encodeURIComponent(id)+'/action','POST',body),
 admin:()=>request('pickup/admin'),
 adminDriver:(id,body)=>request('pickup/admin/drivers/'+encodeURIComponent(id),'POST',body),
 adminRequest:(id,body)=>request('pickup/admin/requests/'+encodeURIComponent(id),'POST',body)
};
