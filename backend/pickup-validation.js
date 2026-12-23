export const retailers=['Vons','Vallarta','Save Mart','Foods Co','Kroger family','Other grocery store'];
export const serviceCities=['Fresno','Clovis'];
export function textField(v,min,max,label){
 if(typeof v!=='string'||v.trim().length<min||v.trim().length>max||/[\x00-\x1f\x7f]/.test(v))throw Error('Enter a valid '+label+'.');
 return v.trim();
}
export function address(v,label){
 if(!v||!serviceCities.includes(v.city))throw Error(label+' must be in Fresno or Clovis.');
 const zip=textField(v.zip,5,5,label+' ZIP');
 if(!(v.city==='Fresno'?/^937\d{2}$/.test(zip):/^936(?:11|12|19)$/.test(zip)))throw Error('Enter a Fresno or Clovis ZIP for '+label+'. Pickup and delivery addresses require dispatch verification.');
 return {street:textField(v.street,5,180,label+' street address'),city:v.city,zip};
}
export function phone(v){const s=textField(v,10,24,'phone number');if(!/^\+?1?\d{10}$/.test(s.replace(/[() .-]/g,'')))throw Error('Enter a valid US phone number.');return s;}
export const laDate=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export function validateRequest(body){
 if(!body||body.agreed!==true)throw Error('Confirm the pilot request terms.');
 if(!Array.isArray(body.stops)||body.stops.length<1||body.stops.length>3)throw Error('Choose one to three pickup stops.');
 const stops=body.stops.map((s,i)=>{
  if(!s||!retailers.includes(s.retailer))throw Error('Choose a grocery retailer for each stop.');
  return {...address(s,'Pickup '+(i+1)),retailer:s.retailer,storeName:s.retailer==='Other grocery store'?textField(s.storeName,2,80,'store name'):s.retailer};
 });
 if(new Set(stops.map(s=>[s.street.toLowerCase().replace(/\s+/g,' '),s.zip].join('|'))).size!==stops.length)throw Error('Combine pickups at the same store into one stop.');
 const date=body.date;if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date<laDate()||Date.parse(date)-Date.parse(laDate())>14*86400000)throw Error('Choose a delivery date within the next 14 days.');
 if(!['9 AM–12 PM','12 PM–3 PM','3 PM–6 PM'].includes(body.window))throw Error('Choose a preferred delivery window.');
 return {stops,dropoff:address(body.dropoff,'Delivery'),phone:phone(body.phone),date,window:body.window};
}
export function validateReady(body,stops){
 if(body?.agreed!==true||!Array.isArray(body.pickups)||body.pickups.length!==stops.length)throw Error('Confirm all stores have prepaid orders and allow your assigned driver to collect them.');
 return stops.map((s,i)=>({...s,reference:textField(body.pickups[i]?.reference,1,80,'order reference for stop '+(i+1)),readyTime:textField(body.pickups[i]?.readyTime,1,80,'confirmed pickup window for stop '+(i+1)),instructions:body.pickups[i]?.instructions?textField(body.pickups[i].instructions,1,240,'pickup instructions'):'',picked:false}));
}
export function validateDriver(body){
 if(body?.agreed!==true)throw Error('Confirm the driver requirements.');
 if(!serviceCities.includes(body.city))throw Error('Select Fresno or Clovis.');
 if(!['Car','SUV','Van'].includes(body.vehicle))throw Error('Select a vehicle.');
 return {phone:phone(body.phone),city:body.city,vehicle:body.vehicle};
}
export function validateFee(cents){if(!Number.isInteger(cents)||cents<0||cents>10000)throw Error('Enter one delivery fee from $0 to $100.');return cents;}

export function pilotFee(date,start){
 const valid=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
 if(!valid(start))throw Error('The launch date has not been set. Delivery dispatch is not open yet.');
 if(!valid(date)||date<start)throw Error('The delivery date must be on or after the pilot launch.');
 return (Date.parse(date)-Date.parse(start))/86400000 <14?0:995;
}
