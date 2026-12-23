import { test, expect, type Page } from '@playwright/test';
import type { AdminOrderDetail } from '../lib/api/admin-failed-deliveries';

const id='00000000-0000-4000-8000-000000010145';
const at='2026-12-23T12:00:00Z';
const item={id:'item-1', productId:'product-1', productNameSnapshot:'Chicken sandwich', productNameArSnapshot:'ساندوتش دجاج', options:[{name:'Sauce',nameAr:'الصوص',valueName:'Without garlic',valueNameAr:'بدون ثوم',priceDeltaMinor:0}],notes:'No onions please',freeTextDescription:null,imageUrls:null,quantity:2,unitPriceMinor:10000,actualAmountMinor:null,requestedWeightGrams:null,actualWeightGrams:null,offerDiscountAmountMinor:2000,orderVendorSegmentId:'s1'};
const detail:AdminOrderDetail={
 id,orderNumber:'HT-100145',status:'PREPARING',customerId:'fictional-customer',fulfillmentType:'DELIVERY',paymentMethod:'MANUAL_TRANSFER',subtotalMinor:25000,deliveryFeeMinor:1500,discountMinor:2000,totalMinor:24500,amountDueMinor:24500,hasPendingAdHocPricing:false,cancellationReason:null,cancelledByRole:null,failureReason:null,failedAt:null,createdAt:at,updatedAt:at,customer:{id:'c1',fullName:'Sample Customer',phone:'00000000000'},driver:{id:'driver-1',fullName:'Sample Driver',phone:'00000000001'},
 deliveryAddress:{line1:'Corrected address — Sample Street',deliveryZone:{id:'zone-2',name:'Example Village',nameAr:'قرية تجريبية',city:'Example City',cityAr:'مدينة تجريبية',governorate:'Example',governorateAr:'تجريبي'}},
 priceConfirmation:{status:'AWAITING_CUSTOMER',dueAt:'2026-12-23T15:30:00Z',confirmedAt:null},delivery:{assignedAt:at,acceptDeadlineAt:null,acknowledgedAt:at,pickedUpAt:null,deliveredAt:null,reassignmentCount:0},
 timeline:[{status:'CONFIRMED',at,actorRole:'ADMIN',actorName:'Historic staff event'}],
 dispatchAlerts:[{id:'alert1',reason:'DRIVER_NOT_RESPONDING',detail:null,createdAt:at,resolvedAt:at}],
 dispatchAttempts:[{outcome:'ASSIGNED',driverId:'driver-1',detail:'Prior dispatch event',at}],
 segments:[{id:'s1',groupType:'VENDOR',vendorBranchId:'b1',vendorName:'Sample Restaurant',status:'PREPARING',subtotalMinor:25000,storeContact:{vendorNameAr:'مطعم تجريبي',branchNameAr:null,phones:[{number:'00000000002',whatsapp:false,label:null}]},items:[item,{...item,id:'item-2',productId:null,productNameSnapshot:null,productNameArSnapshot:null,options:[],notes:'Separate packaging',freeTextDescription:'Custom side dish',quantity:1,priceStatus:'CONFIRMED',actualAmountMinor:5000,unitPriceMinor:null,offerDiscountAmountMinor:null}],removedItems:[{id:'missing1',productNameSnapshot:'Missing dessert',productNameArSnapshot:'حلوى ناقصة',freeTextDescriptionSnapshot:null,quantity:1,removedAmountMinor:3000}],history:[{id:'seg-event',fromStatus:'PENDING',toStatus:'CONFIRMED',at,onBehalfOfVendor:true,actorRole:'ADMIN',actorName:'Old vendor event',reason:null}]}],
 payment:{id:'p1',method:'MANUAL_TRANSFER',status:'UNDER_REVIEW',amountMinor:24500,receivedMinor:0,createdAt:at,updatedAt:at},
 financialEvents:[{id:'event1',type:'VENDOR_COMMISSION_RECOGNIZED',direction:'RECEIVABLE',amountMinor:500}],driverCashRemainders:[],adHocPurchaseRecords:[]
};
const correction={id:'correction-1',reason:'Historic correction reason',actorName:'Historic actor',createdAt:at,oldZone:{name:'Previous village',nameAr:'القرية السابقة'},newZone:{name:'Example Village',nameAr:'قرية تجريبية'},oldLine1:'Old address',newLine1:'Corrected address — Sample Street',pinRemoved:false,oldFeeMinor:2000,newFeeMinor:1500,oldFeeDiscountMinor:0,newFeeDiscountMinor:0,oldTotalMinor:25000,newTotalMinor:24500,customerStep:'NOTICE',refundedMinor:0};
const boardRow={id,orderNumber:detail.orderNumber,status:detail.status,reason:'VERIFY_TRANSFER',priceHold:'AWAITING_CUSTOMER',unverifiedTransfer:true,createdAt:at,area:'Example Village',fulfillmentType:'DELIVERY',paymentMethod:'MANUAL_TRANSFER',paymentStatus:'UNDER_REVIEW',totalMinor:24500,amountDueMinor:24500,segments:[{id:'s1',vendorName:'Sample Restaurant',vendorNameAr:'مطعم تجريبي',status:'PREPARING',groupType:'VENDOR'}],driver:{id:'driver-1',name:'Sample Driver',online:true},exceptions:[{id:'exception-1',status:'AWAITING_OPERATIONS',type:'ITEM_UNAVAILABLE',priority:'HIGH'}],openDispatchAlerts:[],addressReview:false};
const openCase={id:'exception-1',order:{id,orderNumber:detail.orderNumber},status:'AWAITING_OPERATIONS',type:'ITEM_UNAVAILABLE',priority:'HIGH',summary:'Unavailable item — follow up',vendor:'Sample Restaurant',itemCount:1};
async function mock(page:Page,locale='en'){
  await page.addInitScript(({locale})=>{
    localStorage.setItem('hatly_dashboard_user',JSON.stringify({sub:'sample-admin',role:'ADMIN',phone:'00000000000',fullName:'Test operator'}));
    localStorage.setItem('hatly_dashboard_locale',locale);
    sessionStorage.setItem('hatly_dashboard_csrf','fixture-only');
  },{locale});
  await page.route('http://127.0.0.1:3138/api/v1/**',async route=>{
    const p=new URL(route.request().url()).pathname.replace('/api/v1','');
    const headers={'access-control-allow-origin':'http://127.0.0.1:3137','access-control-allow-credentials':'true','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':'content-type,x-csrf-token'};
    if(route.request().method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
    let data:any=[];
    if(p==='/admin/me/permissions')data={role:'ADMIN',permissions:['VIEW_ORDERS','MANAGE_ORDER_FULFILMENT','MANAGE_ORDER_ISSUES','MANAGE_HATLY_SERVICE_PRICING','VERIFY_MANUAL_PAYMENTS','ASSIGN_REASSIGN_ORDERS','CORRECT_ORDER_ADDRESS']};
    else if(p===`/admin/orders/${id}`)data=detail;
    else if(p===`/admin/orders/${id}/address-corrections`)data=[correction];
    else if(p===`/admin/orders/${id}/timeline`)data=[{ref:'unique-history',kind:'FINANCIAL',title:'Historic ledger event',at,amountMinor:500}];
    else if(p===`/admin/orders/${id}/capabilities`)data={adminCanCancel:false,adminCanFailDelivery:false};
    else if(p==='/admin/order-exceptions')data=[openCase];
    else if(p==='/admin/order-exceptions/summary')data={awaitingOperations:1,escalated:0};
    else if(p==='/admin/operations/board')data={items:[boardRow],totalLive:1};
    else if(p==='/staff/notifications/unread-count')data={unreadCount:0};
    else if(p.includes('/changes'))data={items:[],cursor:at,hasMore:false};
    else if(p.includes('summary'))data={};
    await route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify({data,meta:{total:Array.isArray(data)?data.length:1,unreadCount:0}})});
  });
}
test('rendered board and order summary: hierarchy, parallel stages, current prices, fees, separated history',async({page},testInfo)=>{
 await mock(page); await page.goto('/operations');
 await expect(page.getByTestId('workspace-queue-rail')).toBeVisible();
 const row=page.getByTestId('board-row-HT-100145');
 await expect(row).toContainText('Sample Restaurant'); await expect(row).toContainText('Sample Driver');
 await expect(row.getByTestId('board-verify-transfer')).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('workspace.png'),fullPage:true});
 await row.getByRole('button',{name:'Open order workspace'}).click();
 const drawer=page.getByTestId('workspace-order-drawer');
 await expect(drawer.getByTestId('order-current-summary')).toBeVisible();
 await expect(drawer.getByTestId('order-journey').locator('[data-step="validation"]')).toHaveAttribute('data-state','blocked');
 await expect(drawer.getByTestId('order-journey').locator('[data-step="dispatch"]')).toHaveAttribute('data-state','active');
 await expect(drawer.getByTestId('summary-item-item-1')).toContainText('No onions please');
 await expect(drawer.getByTestId('summary-item-item-1')).toContainText('180.00');
 await expect(drawer.getByTestId('summary-item-item-1')).toContainText('200.00');
 await expect(drawer.getByTestId('summary-price-item-2')).toContainText('50.00');
 await expect(drawer.getByTestId('summary-removed-missing1')).toContainText('Missing dessert');
 await expect(drawer.getByTestId('order-current-address')).toContainText('Corrected address');
 await expect(drawer.getByTestId('address-corrected-current')).toBeVisible();
 await expect(drawer.getByTestId('order-action-panel')).toContainText('Unavailable item');
 await expect(drawer.getByTestId('od-timeline')).toHaveCount(0);
 await expect(drawer.getByText('Historic ledger event')).toHaveCount(0);
 await expect(drawer.getByText('Historic correction reason')).toHaveCount(0);
 const fees=drawer.getByTestId('order-fees-breakdown');
 await expect(fees).not.toHaveAttribute('open','');
 await fees.locator('summary').click();
 await expect(fees).toHaveAttribute('open','');
 await expect(drawer.getByTestId('totals-delivery')).toBeVisible();
 await fees.locator('summary').click();
 const summary=await drawer.getByTestId('order-current-summary').boundingBox();
 const panel=await drawer.getByTestId('order-action-panel').boundingBox();
 expect(panel!.x).toBeGreaterThan(summary!.x+summary!.width-2);
 await page.screenshot({path:testInfo.outputPath('order-detail.png'),fullPage:true});
 await drawer.getByRole('tab',{name:'Activity / audit'}).click();
 await expect(drawer.getByTestId('od-timeline')).toBeVisible();
 await expect(drawer.getByText('Historic ledger event')).toBeVisible();
 await expect(drawer.getByText('Historic correction reason',{exact:false})).toBeVisible();
 await expect(drawer.getByTestId('order-current-summary')).toHaveCount(0);
 await drawer.getByRole('tab',{name:'Items & stores'}).click();
 await expect(drawer.getByTestId('segment-ops-s1')).toBeVisible();
 await expect(drawer.getByTestId('segment-history')).toHaveCount(0);
 await expect(drawer.getByTestId('order-price-confirmation')).toBeVisible();
});
test('Arabic mobile: current content and action rail fit; audit stays separated',async({page},testInfo)=>{
 await page.setViewportSize({width:390,height:844}); await mock(page,'ar');
 await page.goto(`/order-search/${id}`);
 await expect(page.getByTestId('order-current-summary')).toBeVisible();
 await expect(page.locator('html')).toHaveAttribute('dir','rtl');
 await expect(page.getByTestId('order-journey')).toContainText('مسار الطلب');
 await expect(page.getByTestId('summary-removed-missing1')).toContainText('حلوى ناقصة');
 await expect(page.getByTestId('order-action-panel')).toBeVisible();
 await expect(page.getByTestId('od-timeline')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
 await page.screenshot({path:testInfo.outputPath('order-detail-ar-mobile.png'),fullPage:true});
});
