import React, { useEffect, useState } from 'react';
import { api, setToken, clearToken } from './api.js';
import ProductCard from './components/ProductCard.jsx';
import CartDrawer from './components/CartDrawer.jsx';
import CheckoutModal from './components/CheckoutModal.jsx';
import WeeklyEssentials from './components/WeeklyEssentials.jsx';
import WeeklyBudget from './components/WeeklyBudget.jsx';
import AuthModal from './components/AuthModal.jsx';
import KrogerShopping from './components/KrogerShopping.jsx';
import {FlyerAdmin,WeeklyFlyers} from './components/Flyers.jsx';
import {PickupBanner,PickupCustomer,DriverPortal,PickupAdmin} from './components/Pickup.jsx';

export default function App() {
  const [flyerAdmin,setFlyerAdmin]=useState(()=>new URLSearchParams(window.location.search).get('flyerAdmin')==='1');
  const [pickupPage,setPickupPage]=useState(()=>new URLSearchParams(window.location.search).get('pickup')||'');
  const [pickupPrefill,setPickupPrefill]=useState([]);
  function openPickup(page,stores=[]){setPickupPrefill(stores);setFlyerAdmin(false);setPickupPage(page);history.replaceState(null,'',page?'?pickup='+page:window.location.pathname);window.scrollTo(0,0);}
  const [user, setUser] = useState(null);
  const [stores, setStores] = useState([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [storeId, setStoreId] = useState('');
  const [compare, setCompare] = useState([]);
  const [cart, setCart] = useState({ items: [], subtotal: 0 });
  const [showCart, setShowCart] = useState(false);
  const [showAuth, setShowAuth] = useState(false);
  const [showCheckout, setShowCheckout] = useState(false);
  const [toast, setToast] = useState('');

  useEffect(() => { api.stores().then(setStores); }, []);

  useEffect(() => {
    if (!user) { setCompare([]); return; }
    load();
  }, [query, category, storeId, user]);

  async function load() {
    try {
      const [products, cartData] = await Promise.all([
        api.products({ q: query, category, storeId }),
        api.cart()
      ]);
      setCompare(groupProducts(products));
      setCart(cartData);
    } catch (e) { flash(e.message); }
  }

  function groupProducts(products) {
    const map = {};
    for (const p of products) (map[p.name] ||= []).push(p);
    return Object.entries(map).map(([name, offers]) => ({
      name,
      offers: offers.sort((a, b) => a.unit_price - b.unit_price),
      best: offers[0]
    }));
  }

  function flash(msg) { setToast(msg); setTimeout(() => setToast(''), 2500); }

  async function onGuest() {
    const { token, user } = await api.guestLogin();
    setToken(token); setUser(user); setShowAuth(false); flash('Signed in as guest');
  }

  async function orderWeekly(list) {
    const products=await api.products();
    const selected=list.map(item=>({item,offer:products.filter(p=>p.name===item.name).sort((a,b)=>a.unit_price-b.unit_price)[0]}));
    if(selected.some(x=>!x.offer))throw new Error('Some essentials are unavailable. Update your list before ordering.');
    if(!user)await onGuest();
    const existing=await api.cart();
    for(const {item,offer} of selected){
      const row=existing.items.find(x=>x.id===offer.id);
      if(row)await api.updateCartItem(row.id,item.qty);
      else await api.addToCart(offer.id,item.qty);
    }
    setCart(await api.cart());setShowCart(true);
  }

  async function addToCart(productId) {
    if (!user) { setShowAuth(true); return; }
    await api.addToCart(productId, 1);
    const c = await api.cart();
    setCart(c); flash('Added to cart');
  }

  async function updateQty(id, qty) {
    await api.updateCartItem(id, qty);
    setCart(await api.cart());
  }

  async function removeItem(id) {
    await api.removeCartItem(id);
    setCart(await api.cart());
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo">🛒</span>
          <div>
            <h1>Grochr</h1>
            <p>Grocery shopping in a hurry — save time and money.</p>
          </div>
        </div>
        <div className="header-actions">
          {user ? <><span className="user">{user.name}</span><button onClick={async()=>{try{if(user.id)await api.logout();clearToken();setUser(null);setCart({items:[],subtotal:0});}catch(e){flash(e.message);}}}>Sign out</button></> : <button onClick={() => setShowAuth(true)}>Sign in</button>}
          <button className="cart-btn" onClick={() => setShowCart(true)}>
            Unified Cart · ${cart.subtotal.toFixed(2)} ({cart.items.reduce((s, i) => s + i.qty, 0)})
          </button>
        </div>
      </header>

      {pickupPage==='customer'?<PickupCustomer account={user?.id||null} prefill={pickupPrefill} onSignIn={()=>setShowAuth(true)} onBack={()=>openPickup('')}/>:pickupPage==='driver'?<DriverPortal account={user?.id||null} onSignIn={()=>setShowAuth(true)} onBack={()=>openPickup('')}/>:pickupPage==='admin'?<PickupAdmin account={user?.id||null} onSignIn={()=>setShowAuth(true)} onBack={()=>openPickup('')}/>:flyerAdmin?<FlyerAdmin account={user?.id||null} onSignIn={()=>setShowAuth(true)} onBack={()=>{setFlyerAdmin(false);history.replaceState(null,'',window.location.pathname);}}/>:<>
      <section className="hero"><div><span className="eyebrow">YOUR SMART GROCERY COMPANION</span><h2>Save time.<br/>Save money.</h2><p>Combine your purchases from different grocery stores at the lowest available prices. Compare specials, build one shopping cart and explore delivery options.</p><button onClick={async()=>{if(!user)await onGuest();document.getElementById('shop').scrollIntoView({behavior:'smooth'});}}>Start shopping</button><small>Multiple stores. One cart. More savings.</small></div><svg viewBox="0 0 320 280" role="img" aria-label="Red apple with an analog clock"><defs><linearGradient id="apple" x2="1" y2="1"><stop stopColor="#ff6754"/><stop offset="1" stopColor="#a81223"/></linearGradient></defs><ellipse cx="160" cy="258" rx="100" ry="12" fill="#ded9c9"/><path d="M160 66 C89 22 25 78 43 155 C55 220 105 270 160 244 C215 270 265 220 277 155 C295 78 231 22 160 66Z" fill="url(#apple)"/><path d="M160 68 Q155 35 174 15" stroke="#79502d" strokeWidth="10" fill="none" strokeLinecap="round"/><path d="M170 47 Q210 0 259 25 Q226 65 170 47" fill="#368b36"/><circle cx="160" cy="155" r="75" fill="#e0d8c8"/><circle cx="160" cy="155" r="66" fill="#fffdf5"/>{Array.from({length:12},(_,i)=><line key={i} x1="160" y1="96" x2="160" y2="106" stroke="#283b30" strokeWidth="3" transform={'rotate('+i*30+' 160 155)'}/>)}<path d="M123 128 L160 155 L202 121" fill="none" stroke="#283b30" strokeWidth="7" strokeLinecap="round"/><circle cx="160" cy="155" r="6" fill="#b91e2d"/></svg></section>
      <section className="grocery-gallery" aria-label="Everyday grocery essentials"><h2>Your everyday essentials</h2><p>Multiple stores. One cart.</p><div className="grocery-gallery-grid"><figure><img src="/images/milk.svg" alt="Milk" width="240" height="170"/><figcaption>Milk</figcaption></figure><figure><img src="/images/orange-juice.svg" alt="Orange Juice" width="240" height="170"/><figcaption>Orange Juice</figcaption></figure><figure><img src="/images/bread.svg" alt="Bread" width="240" height="170"/><figcaption>Bread</figcaption></figure><figure><img src="/images/produce.svg" alt="Fresh Produce" width="240" height="170"/><figcaption>Fresh Produce</figcaption></figure><figure><img src="/images/cart.svg" alt="Shopping Cart" width="240" height="170"/><figcaption>Shopping Cart</figcaption></figure></div></section>
      <section className="amazon-source" aria-labelledby="amazon-title"><h2 id="amazon-title">Shop Amazon — Grocery &amp; Delivery</h2><p>Shop pantry essentials, fresh groceries and recurring purchases directly on Amazon.</p><p><small>As an Amazon Associate I earn from qualifying purchases.</small></p><div className="amazon-links"><a href="https://www.amazon.com/s?k=grocery&amp;tag=grochr-20" target="_blank" rel="noopener noreferrer">Shop Amazon Grocery</a><a href="https://www.amazon.com/amazonfresh?tag=grochr-20" target="_blank" rel="noopener noreferrer">Shop Amazon Fresh</a><a href="https://www.amazon.com/subscribeandsave?tag=grochr-20" target="_blank" rel="noopener noreferrer">Explore Subscribe &amp; Save</a></div><small>Amazon determines prices, availability, delivery eligibility and fees at your address. Purchases are completed separately on Amazon.</small></section>
      <KrogerShopping accountId={user?.id||null} account={Boolean(user?.id)} onSignIn={()=>setShowAuth(true)}/>
      <WeeklyFlyers onPickup={stores=>openPickup('customer',stores)}/>
      <PickupBanner onCustomer={()=>openPickup('customer')} onDriver={()=>openPickup('driver')}/>
      <WeeklyBudget onOrder={orderWeekly}/>
      <WeeklyEssentials key={user?.id||'guest'} account={Boolean(user?.id)} onOrder={orderWeekly}/>
      <p className="banner">Demo mode — sample grocery prices and delivery estimates. No live orders or payments.</p><section className="controls" id="shop">
        <input
          placeholder="Search products (e.g. chicken, milk, coffee)…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <select value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {['Meat','Dairy','Produce','Bakery','Pantry'].map(c => <option key={c}>{c}</option>)}
        </select>
        <select value={storeId} onChange={e => setStoreId(e.target.value)}>
          <option value="">All stores</option>
          {stores.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </section>

      {!user && (
        <div className="banner">
          Sign in to compare prices and check out. <button onClick={() => setShowAuth(true)}>Get started</button>
        </div>
      )}

      <main className="grid">
        {compare.map(group => (
          <ProductCard key={group.name} group={group} onAdd={addToCart} />
        ))}
        {user && !compare.length && <p className="empty">No products match your search.</p>}
      </main>

      <footer className="flyer-admin-link"><button onClick={()=>{setFlyerAdmin(true);history.replaceState(null,'','?flyerAdmin=1');window.scrollTo(0,0);}}>Flyer administration</button><div className="pickup-footer"><button onClick={()=>openPickup('driver')}>Independent driver portal</button><button onClick={()=>openPickup('admin')}>Pickup dispatch administration</button></div></footer>
      </>}

      {showCart && (
        <CartDrawer
          cart={cart}
          onClose={() => setShowCart(false)}
          onUpdate={updateQty}
          onRemove={removeItem}
          onCheckout={() => { setShowCart(false); setShowCheckout(true); }}
        />
      )}

      {showCheckout && (
        <CheckoutModal
          onClose={() => setShowCheckout(false)}
          onPlaced={async () => { setCart(await api.cart()); flash('Order placed!'); }}
        />
      )}

      {showAuth && (
        <AuthModal
          onClose={() => setShowAuth(false)}
          onGuest={onGuest}
          onAuth={(token, u) => { setToken(token); setUser(u); setShowAuth(false); }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
