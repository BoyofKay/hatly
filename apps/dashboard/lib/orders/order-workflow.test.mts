import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderWorkFacts, orderLineAmounts } from './order-workflow.ts';
import type { AdminOrderDetail } from '../api/admin-failed-deliveries';
const base = { status:'PREPARING',paymentMethod:'COD',fulfillmentType:'DELIVERY',segments:[],driver:null,dispatchAlerts:[] } as unknown as AdminOrderDetail;
const item = {productId:'p',quantity:2,unitPriceMinor:10000,actualAmountMinor:null,offerDiscountAmountMinor:2000} as AdminOrderDetail['segments'][number]['items'][number];
test('assignment and outstanding price/payment can coexist without implying validation completion',()=>{
 const f=orderWorkFacts({...base,driver:{id:'d',fullName:'Driver',phone:''},paymentMethod:'MANUAL_TRANSFER',priceConfirmation:{status:'AWAITING_CUSTOMER',dueAt:null,confirmedAt:null}});
 assert.equal(f.steps.find(x=>x.id==='dispatch')?.state,'active');
 assert.equal(f.steps.find(x=>x.id==='validation')?.state,'blocked');
 assert.equal(f.steps.find(x=>x.id==='outcome')?.state,'waiting');
});
test('pickup does not imply driver assignment; cancellation does not mark earlier waiting stages complete',()=>{
 const f=orderWorkFacts({...base,status:'READY_FOR_PICKUP',fulfillmentType:'PICKUP'});
 assert.equal(f.steps.find(x=>x.id==='dispatch')?.state,'active');
 const cancelled=orderWorkFacts({...base,status:'CANCELLED',paymentMethod:'MANUAL_TRANSFER'});
 assert.equal(cancelled.steps.find(x=>x.id==='validation')?.state,'waiting');
 assert.equal(cancelled.steps.find(x=>x.id==='outcome')?.state,'failed');
});
test('item offers display recorded gross, discount, net without allocating order-level discounts',()=>{
 assert.deepEqual(orderLineAmounts(item),{gross:20000,discount:2000,net:18000});
 assert.deepEqual(orderLineAmounts({...item,estimatedAmountMinor:3000,finalAmountMinor:4000,offerDiscountAmountMinor:500}),{gross:4000,discount:500,net:3500});
 assert.deepEqual(orderLineAmounts({...item,productId:null,priceStatus:'CONFIRMED',actualAmountMinor:0,offerDiscountAmountMinor:null}),{gross:0,discount:0,net:0});
 assert.deepEqual(orderLineAmounts({...item,productId:null,priceStatus:'PENDING'}),{gross:null,discount:null,net:null});
});
