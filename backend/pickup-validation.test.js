import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateRequest,validateReady,validateDriver,pilotFee,laDate} from './pickup-validation.js';
const data={agreed:true,stops:[{retailer:'Vons',street:'123 Example Ave',city:'Fresno',zip:'93701'},{retailer:'Save Mart',street:'321 Example Ave',city:'Clovis',zip:'93612'}],dropoff:{street:'456 Example Ave',city:'Fresno',zip:'93728'},phone:'5595550100',date:laDate(),window:'12 PM–3 PM'};
test('two free weeks are launch-wide, then exactly $9.95',()=>{
 assert.equal(pilotFee('2026-12-22','2026-12-22'),0);
 assert.equal(pilotFee('2027-01-04','2026-12-22'),0);
 assert.equal(pilotFee('2027-01-05','2026-12-22'),995);
 assert.throws(()=>pilotFee('2026-12-22',null));
 assert.throws(()=>pilotFee('2026-12-21','2026-12-22'));
});
test('accepts two eligible stops and one dropoff, rejects invalid coverage and duplicate stops',()=>{
 assert.equal(validateRequest(data).stops.length,2);
 assert.throws(()=>validateRequest({...data,dropoff:{...data.dropoff,city:'Sacramento',zip:'95814'}}));
 assert.throws(()=>validateRequest({...data,stops:[data.stops[0],data.stops[0]]}));
 assert.throws(()=>validateRequest({...data,stops:Array(4).fill(data.stops[0])}));
 assert.throws(()=>validateRequest({...data,agreed:false}));
});
test('driver onboarding only accepts local candidates and explicit acknowledgement',()=>{
 assert.equal(validateDriver({phone:'5595550100',city:'Fresno',vehicle:'Car',agreed:true}).city,'Fresno');
 assert.throws(()=>validateDriver({phone:'5595550100',city:'Los Angeles',vehicle:'Car',agreed:true}));
 assert.throws(()=>validateDriver({phone:'5595550100',city:'Clovis',vehicle:'Car',agreed:false}));
});
test('all prepaid pickups require confirmed references and windows',()=>{
 const stops=validateRequest(data).stops;
 assert.throws(()=>validateReady({agreed:true,pickups:[{reference:'1',readyTime:'2 PM'}]},stops));
 const ready=validateReady({agreed:true,pickups:[{reference:'1',readyTime:'2 PM'},{reference:'2',readyTime:'2:30 PM'}]},stops);
 assert.equal(ready.length,2);assert.equal(ready[0].picked,false);
});
