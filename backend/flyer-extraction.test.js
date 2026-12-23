import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateMetadata,validateFile,cleanOffers,extractOffers,currentDate} from './flyer-extraction.js';
const row={name:'Milk',size:'1 gal',price_cents:500,quantity:2,unit:'package',conditions:'Loyalty card required',review_required:false};
test('reject invalid ZIPs, impossible dates, and unknown retailers',()=>{
 const good={retailer:'Vons',start:currentDate(),end:currentDate(),zips:['93701','93701','93728']};
 assert.deepEqual(validateMetadata(good).zips,['93701','93728']);
 for(const patch of [{zips:['ABC']},{end:'2020-01-01'},{start:'2026-02-31'},{retailer:'Unknown'}])assert.throws(()=>validateMetadata({...good,...patch}));
});
test('validates signature and rejects disallowed source types',()=>{
 const data=Buffer.from('%PDF-1.7\n%%EOF').toString('base64');
 assert.equal(validateFile({mime:'application/pdf',data}).mime,'application/pdf');
 assert.throws(()=>validateFile({mime:'image/jpeg',data}));
 assert.throws(()=>validateFile({mime:'text/html',data}));
});
test('preserves multi-buy price and coupon; blocks missing or unreviewed items',()=>{
 assert.deepEqual(cleanOffers([row],{publish:true}),[row]);
 for(const patch of [{price_cents:null},{quantity:0},{review_required:true},{review_required:undefined},{unit:'other'}])assert.throws(()=>cleanOffers([{...row,...patch}],{publish:true}));
 assert.throws(()=>cleanOffers([],{publish:true}));
});
test('calls Responses API with structured output, requires human review',async()=>{
 const previous=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='mock-test-key';
 try{
  const offers=await extractOffers({retailer:'Vons',mime:'application/pdf',buffer:Buffer.from('%PDF-1.7')},async(url,opt)=>{
   assert.equal(url,'https://api.openai.com/v1/responses');const body=JSON.parse(opt.body);
   assert.equal(body.store,false);assert.equal(body.text.format.strict,true);assert.equal(body.input[1].content[1].type,'input_file');
   return {ok:true,json:async()=>({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({offers:[row]})}]}]})};
  });
  assert.equal(offers[0].price_cents,500);assert.equal(offers[0].review_required,true);
 }finally{if(previous===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previous;}
});
