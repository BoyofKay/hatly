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
async function mock(page:Page,locale='en',withAlerts=false,permissions=['VIEW_ORDERS','MANAGE_ORDER_FULFILMENT','MANAGE_ORDER_ISSUES','MANAGE_HATLY_SERVICE_PRICING','VERIFY_MANUAL_PAYMENTS','ASSIGN_REASSIGN_ORDERS','CORRECT_ORDER_ADDRESS','VIEW_FINANCIALS']){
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
    if(p==='/admin/me/permissions')data={role:'ADMIN',permissions};
    else if(p===`/admin/orders/${id}`)data=detail;
    else if(p===`/admin/orders/${id}/address-corrections`)data=[correction];
    else if(p===`/admin/orders/${id}/timeline`)data=[{ref:'unique-history',kind:'FINANCIAL',title:'Historic ledger event',at,amountMinor:500}];
    else if(p===`/admin/orders/${id}/capabilities`)data={adminCanCancel:false,adminCanFailDelivery:false};
    else if(p==='/admin/order-exceptions')data=[{...openCase,customer:{name:'Sample Customer'},ageSeconds:1200,requiredAction:'REVIEW'}];
    else if(p==='/admin/order-exceptions/summary')data={open:5,awaitingCustomer:1,awaitingOperations:3,escalated:1,unassigned:3,isolated:1,oldestOpenSeconds:3600};
    else if(p==='/admin/operations/board')data={items:[boardRow],totalLive:1};
    else if(p==='/admin/control-tower/summary')data={generatedAt:at,automaticDispatchEnabled:true,ordersByStatus:{PREPARING:1,DELIVERED:1},attention:{awaitingAssignment:1,awaitingWithOpenNoDriverAlert:1,awaitingWithoutAlert:0,releasedAwaitingManualAssignment:0,assignedPastAcceptDeadline:0,readyForCustomerPickup:0,failedDeliveriesUnresolved:0},operations:{actionRequired:1,transfersToVerify:1,refundsToSend:0,refundRequestsOpen:0,openDispatchAlerts:{ASSIGNMENT_ERROR:1,NO_ELIGIBLE_DRIVER:0,AUTO_ASSIGN_DISABLED:0,DRIVER_NOT_RESPONDING:0,ACKNOWLEDGEMENT_OVERDUE:0},pendingAcceptanceAlertMinutes:5,pendingAcceptance:1,pendingAcceptanceOverdue:1,preparationOverdue:0,partiallyRejectedActiveOrders:0},drivers:{approved:1,onlineAndAvailable:1,onlineBusy:0,offline:0,pendingVerification:0}};
    else if(p==='/admin/operations/stores-now')data={stores:[{branchId:'b1',branchName:'Sample Branch',vendorName:'Sample Restaurant',vendorNameAr:'مطعم تجريبي',isOpen:true,acceptanceMode:'HATLY',contacts:[{name:'Sample owner',phone:'00000000002',role:'OWNER'}],counts:{notAccepted:1,lateAccept:1,preparing:0,latePreparation:0,ready:0},oldestWaitingAt:at,parts:[{segmentId:'s1',status:'PENDING',createdAt:at,expectedReadyAt:null,orderId:id,orderNumber:detail.orderNumber,fulfillmentType:'DELIVERY',unverifiedTransfer:false,lateAccept:true,latePreparation:false}]}],acceptAlertMinutes:5,truncated:false,totalParts:1};
    else if(p==='/admin/control-tower/deliveries')data=[{orderId:id,orderNumber:detail.orderNumber,status:'READY_FOR_PICKUP',statusSince:at,createdAt:at,deliveryAddress:detail.deliveryAddress,hasPendingHatlyServicePricing:false,driver:null,assignedAt:null,acceptDeadlineAt:null,acceptDeadlinePassed:false,reassignmentCount:0,openDispatchAlert:null,released:null}];
    else if(p==='/admin/control-tower/drivers')data=[{id:'driver-1',fullName:'Sample Driver',phone:'00000000001',isOnline:true,isAvailable:true,verificationStatus:'APPROVED',vehicleTypeName:'Bike',lastLocationAt:null,activeDelivery:null}];
    else if(p==='/admin/manual-transfer-payments')data=[{id:'p1',orderId:id,method:'MANUAL_TRANSFER',status:'UNDER_REVIEW',amountMinor:24500,receivedMinor:4500,claimedAt:at,verifiedByUserId:null,verifiedAt:null,rejectionReason:null,orderNumber:detail.orderNumber,orderTotalMinor:24500,customerName:'Sample Customer',customerPhone:'00000000000',electronicPaymentMethod:'INSTAPAY',hatlyNumber:'00000000003'}];
    else if(p==='/admin/orders') {
      const u=new URL(route.request().url());
      const sample={id,orderNumber:detail.orderNumber,status:'PREPARING',createdAt:at,totalMinor:24500,paymentMethod:'MANUAL_TRANSFER',paymentStatus:'UNDER_REVIEW',fulfillmentType:'DELIVERY',customer:detail.customer,segmentCount:1,hasPendingHatlyServicePricing:false,vendorNames:['Sample Restaurant']};
      data=u.searchParams.get('statuses')?.includes('DELIVERED')?[{...sample,status:'DELIVERED',paymentStatus:'PAID'}]:[sample];
    }
    else if(p==='/admin/refunds')data={items:[{eventId:'r1',orderId:id,orderNumber:detail.orderNumber,state:'SENT',recordedAt:at,sentAt:at,amountMinor:28250}],summary:{toSendMinor:0,sentMinor:28250},nextCursor:null};
    else if(p==='/admin/alerts')data=[{id:'system-alert',acknowledged:false}];
    else if(p==='/admin/ops-alerts' && withAlerts) data=['a1','a2'].map((aid,i)=>({id:aid,category:'NEW_ORDER',priority:'CRITICAL',orderId:i?id:'fictional-other',orderNumber:i?detail.orderNumber:'HT-100146',detail:null,openedAt:at,acknowledgedAt:null,acknowledgedBy:null,resolvedAt:null,resolution:null,pushRounds:0,href:'/order-management?order='+id}));
    else if(p==='/staff/notifications/unread-count')data={unreadCount:0};
    else if(p.includes('/changes'))data={items:[],cursor:at,hasMore:false};
    else if(p.includes('summary'))data={};
    await route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify({data,meta:{total:Array.isArray(data)?data.length:1,page:1,limit:25,unreadCount:0}})});
  });
}
test('rendered board and order summary: hierarchy, parallel stages, current prices, fees, separated history',async({page},testInfo)=>{
 await mock(page); await page.goto('/operations');
 await expect(page.getByTestId('workspace-queue-rail')).toBeVisible();
 await expect(page.getByTestId('workload-summary')).toHaveCount(0);
 await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
 await expect(page.getByTestId('board-other-exceptions')).toContainText('Awaiting operations: 3');
 await expect(page.getByTestId('board-other-exceptions')).toContainText('Escalated: 1');
 await expect(page.getByTestId('board-filter-EXCEPTIONS')).toContainText('1');
 await expect(page.getByTestId('board-filter-VERIFY_TRANSFER')).toContainText('1');
 const row=page.getByTestId('board-row-HT-100145');
 await expect(row).toContainText('Sample Restaurant'); await expect(row).toContainText('Sample Driver');
 await expect(row.getByTestId('board-verify-transfer')).toBeVisible();
 expect((await row.boundingBox())!.y).toBeLessThan(400);
 await page.getByTestId('board-filter-VERIFY_TRANSFER').click();
 await expect(row).toBeVisible();
 await page.getByTestId('board-filter-urgent').click();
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

test('compact outcomes and master order register: workflows and order presets are reachable without duplicate controls',async({page},testInfo)=>{
 await mock(page);
 await page.goto('/order-outcomes');
 await expect(page.getByTestId('section-subtabs').getByRole('link',{name:'Failed Deliveries'})).toBeVisible();
 await expect(page.getByRole('link',{name:'Resolve failed deliveries'})).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Refund requests & proof'})).toHaveCount(0);
 await expect(page.getByRole('cell',{name:'Delivered',exact:true})).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('outcomes.png'),fullPage:true});
 await page.getByTestId('section-subtabs').getByRole('link',{name:'Failed Deliveries'}).click();
 const failed=page.getByTestId('failed-delivery-summary');
 await expect(failed).toContainText('Waiting for a decision: 0');
 await expect(page.getByText('No unresolved failed deliveries.')).toBeVisible();
 expect((await page.getByText('No unresolved failed deliveries.').boundingBox())!.y).toBeLessThan(500);
 await page.screenshot({path:testInfo.outputPath('failed-deliveries.png'),fullPage:true});
 await page.getByTestId('section-subtabs').getByRole('link',{name:'Refund requests'}).click();
 await expect(page.getByTestId('refund-requests-count-value')).toHaveText('0');
 await expect(page.getByText('No refund requests awaiting.')).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('refund-requests.png'),fullPage:true});
 await page.getByTestId('section-subtabs').getByRole('link',{name:'Refund records'}).click();
 await expect(page.getByTestId('refund-record-totals')).toContainText('282.50');
 await page.screenshot({path:testInfo.outputPath('refund-records.png'),fullPage:true});
 await page.getByRole('link',{name:'All Orders',exact:true}).click();
 await expect(page.getByTestId('orders-table')).toBeVisible();
 await expect(page.getByTestId('order-views')).toHaveCount(0);
 await expect(page.getByTestId('attention-strip')).toHaveCount(0);
 await expect(page.getByTestId('order-view-filter')).toHaveCount(0);
 await page.screenshot({path:testInfo.outputPath('all-orders.png'),fullPage:true});
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await expect(page.getByTestId('order-view-filter').locator('option')).toHaveCount(10);
 await page.getByTestId('order-view-filter').selectOption('preparing');
 await expect(page).toHaveURL(/view=preparing/);
 await expect(page.getByTestId('active-order-view')).toContainText('In preparation');
 await page.getByRole('button',{name:/Filters/}).click();
 await expect(page.getByTestId('active-order-view')).toBeVisible();
});
test('Home is analytics and explicit post-login entry opens only Workspace; mobile RTL queue and compact nav fit',async({page},testInfo)=>{
 await mock(page,'ar');
 await page.setViewportSize({width:390,height:844});
 await page.goto('/home');
 await expect(page.getByTestId('admin-overview')).toBeVisible();
 await expect(page.getByTestId('operations-board')).toHaveCount(0);
 await expect(page.getByTestId('home-open-workspace')).toBeVisible();
 await page.goto('/home?start=1');
 await expect(page).toHaveURL(/\/operations$/);
 await expect(page.getByTestId('mobile-work-queue')).toBeVisible();
 await page.getByTestId('mobile-work-queue').selectOption('VERIFY_TRANSFER');
 const row=page.getByTestId('board-row-HT-100145');
 await expect(row.getByTestId('board-verify-transfer')).toBeVisible();
 await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
 await page.screenshot({path:testInfo.outputPath('workspace-ar-mobile.png'),fullPage:true});
});

test('compact alarm retains first immediate action, expandable additional alerts and device setup',async({page},testInfo)=>{
 await mock(page,'en',true); await page.goto('/operations');
 const bar=page.getByTestId('ops-alarm-bar');
 await expect(bar).toContainText('2 urgent alerts need you');
 await expect(bar.locator('[data-testid^="ops-alarm-item-"]')).toHaveCount(1);
 await expect(bar.getByTestId('ops-alarm-open')).toBeVisible();
 await expect(bar.getByTestId('ops-alarm-ack')).toBeVisible();
 await bar.getByTestId('ops-alarm-expand').click();
 await expect(bar.locator('[data-testid^="ops-alarm-item-"]')).toHaveCount(2);
 await bar.getByTestId('ops-alarm-expand').click();
 await expect(bar.locator('[data-testid^="ops-alarm-item-"]')).toHaveCount(1);
 await page.screenshot({path:testInfo.outputPath('workspace-compact-alarm.png'),fullPage:true});
});


test('dedicated views share compact navigation, counts and real action entry points',async({page},testInfo)=>{
 await mock(page,'en',true); await page.goto('/operations');
 const nav=page.getByTestId('section-tabs');
 for(const name of ['Operations Workspace','Order Outcomes','All Orders','Payment Records','Alerts','Notifications','Notification setup']) await expect(nav.getByRole('link',{name:new RegExp('^'+name)})).toBeVisible();
 await expect(nav.getByTestId('section-tabs-more')).toHaveCount(0);
 const rail=page.getByTestId('workspace-queue-rail');
 await rail.getByTestId('workspace-view-stores-now').click();
 await expect(page).toHaveURL(/stores-now$/);
 await expect(rail.getByTestId('workspace-view-stores-now')).toHaveAttribute('aria-current','page');
 await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
 await expect(rail.getByTestId('board-filter-VERIFY_TRANSFER')).toContainText('1');
 await expect(page.getByTestId('operations-banner')).toHaveCount(0);
 await expect(page.getByTestId('ops-alarm-bar')).toBeVisible();
 await expect(page.getByTestId('sn-summary')).toContainText('1 not accepted after 5 min');
 await expect(page.getByTestId('sn-part-s1').getByRole('button',{name:'Accept & start preparing'})).toBeVisible();
 await expect(page.getByTestId('sn-call')).toBeVisible();
 expect((await page.getByTestId('sn-summary').boundingBox())!.height).toBeLessThan(60);
 await page.screenshot({path:testInfo.outputPath('specialized-stores.png'),fullPage:true});
 await rail.getByTestId('board-other-assign-errors').click();
 await expect(rail.getByTestId('board-other-assign-errors')).toHaveAttribute('aria-current','page');
 await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
 await expect(page.getByTestId('ct-urgent')).toBeVisible();
 await expect(page.getByTestId('ct-kpis')).toHaveCount(0);
 await expect(page.getByTestId('ct-operations')).toHaveCount(0);
 await expect(page.getByTestId('ct-urgent')).toContainText('Waiting for a driver');
 await expect(page.getByTestId('ct-row-HT-100145')).toBeVisible();
 expect((await page.getByTestId('ct-row-HT-100145').boundingBox())!.y).toBeLessThan(650);
 await page.screenshot({path:testInfo.outputPath('specialized-dispatch.png'),fullPage:true});
 await page.getByTestId('ct-operational-details-toggle').click();
 await expect(page.getByTestId('ct-operations')).toBeVisible();
 await expect(page.getByTestId('ct-refunds-to-send').getByRole('link')).toHaveAttribute('href','/refund-requests');
 await page.getByTestId('ct-operational-details-toggle').click();
 await page.getByTestId('ct-tools-toggle').click();
 await expect(page.getByRole('button',{name:'Save this view'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Export visible rows (CSV)'})).toBeVisible();
 await rail.getByTestId('workspace-view-manual-transfer').click();
 await expect(rail.getByTestId('workspace-view-manual-transfer')).toHaveAttribute('aria-current','page');
 await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
 const transfer=page.getByTestId('transfer-HT-100145');
 await expect(transfer).toContainText('200.00');
 await expect(transfer.getByTestId('transfer-rest')).toContainText('45.00');
 await expect(transfer.getByRole('button',{name:'Approve',exact:true})).toBeVisible();
 await expect(transfer.getByRole('button',{name:'Reject',exact:true})).toBeVisible();
 await expect(page.getByTestId('operations-banner')).toHaveCount(0);
 await page.screenshot({path:testInfo.outputPath('specialized-transfers.png'),fullPage:true});
 await transfer.getByRole('button',{name:'Approve',exact:true}).click();
 await expect(page.getByRole('dialog')).toContainText('Confirm Hatly received');
 await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
 await rail.getByTestId('board-other-exceptions').click();
 await expect(rail.getByTestId('board-other-exceptions')).toHaveAttribute('aria-current','page');
 await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
 await expect(page.getByTestId('exception-tab-AWAITING_OPERATIONS')).toContainText('3');
 await page.getByTestId('exception-tab-AWAITING_OPERATIONS').click();
 await expect(page.getByTestId('exception-tab-AWAITING_OPERATIONS')).toHaveAttribute('aria-selected','true');
 await expect(page.getByRole('button',{name:'Open',exact:true})).toBeVisible();
 await expect(page.getByTestId('operations-banner')).toHaveCount(0);
 await page.screenshot({path:testInfo.outputPath('specialized-exceptions.png'),fullPage:true});
 await rail.getByTestId('board-filter-PRICE').click();
 await expect(page).toHaveURL(/operations\?queue=PRICE$/);
 await expect(rail.getByTestId('board-filter-PRICE')).toHaveAttribute('aria-current','page');
 await expect(page.getByTestId('board-row-HT-100145')).toBeVisible();
 await page.goBack();
 await expect(rail.getByTestId('board-other-exceptions')).toHaveAttribute('aria-current','page');
 await rail.getByTestId('board-filter-NEW').click();
 await expect(page).toHaveURL(/operations\?queue=NEW$/);
 await expect(rail.getByTestId('board-filter-NEW')).toHaveAttribute('aria-current','page');
 await expect(page.getByTestId('board-row-HT-100145')).toHaveCount(0);
});
test('Arabic phone dedicated views wrap without page overflow; actions stay visible',async({page},testInfo)=>{
 await page.setViewportSize({width:390,height:844}); await mock(page,'ar');
 await page.goto('/operations');
 const select = page.getByTestId('mobile-work-queue');
 await expect(select).toBeVisible();
 for(const [path, tid] of [['stores-now','sn-part-s1'],['control-tower','ct-row-HT-100145'],['manual-transfer','transfer-HT-100145'],['exceptions','exception-tab-AWAITING_OPERATIONS']]){
   await select.selectOption('/'+path);
   await expect(page).toHaveURL(new RegExp('/'+path+'$'));
   await expect(select).toHaveValue('/'+path);
   await expect(page.getByTestId('section-subtabs')).toHaveCount(0);
   await expect(page.getByTestId(tid)).toBeVisible();
   await expect(page.locator('html')).toHaveAttribute('dir','rtl');
   await expect(page.getByTestId('section-tabs-more')).toHaveCount(0);
   await expect(page.getByTestId('operations-banner')).toHaveCount(0);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth),path).toBeLessThanOrEqual(1);
   await page.screenshot({path:testInfo.outputPath(path+'-ar-mobile.png'),fullPage:true});
 }
});


test('medium desktop pane switches wide dispatch and exception tables to usable cards',async({page},testInfo)=>{
 await page.setViewportSize({width:1280,height:900}); await mock(page);
 await page.goto('/control-tower');
 await expect(page.getByTestId('workspace-queue-rail')).toBeVisible();
 await expect(page.getByTestId('ct-cards')).toBeVisible();
 await expect(page.getByTestId('ct-table')).toHaveCount(0);
 await expect(page.getByTestId('ct-row-HT-100145').getByTestId('ct-action-HT-100145')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
 await page.screenshot({path:testInfo.outputPath('dispatch-medium-desktop.png'),fullPage:true});
 await page.getByTestId('board-other-exceptions').click();
 await expect(page.getByRole('button',{name:'Open',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(1);
 await page.screenshot({path:testInfo.outputPath('exceptions-medium-desktop.png'),fullPage:true});
 await page.setViewportSize({width:1600,height:1000});
 await page.getByTestId('board-other-assign-errors').click();
 await expect(page.getByTestId('ct-table')).toBeVisible();
 await expect(page.getByTestId('ct-cards')).toHaveCount(0);
});
test('transfer-only role retains its permitted view without loading or exposing order queues',async({page})=>{
 const requested:string[]=[];
 page.on('request', r=>requested.push(r.url()));
 await mock(page,'en',false,['VERIFY_MANUAL_PAYMENTS']);
 await page.goto('/manual-transfer');
 const rail=page.getByTestId('workspace-queue-rail');
 await expect(rail.getByTestId('workspace-view-manual-transfer')).toHaveAttribute('aria-current','page');
 await expect(rail.getByTestId('board-filter-all')).toHaveCount(0);
 await expect(rail.getByTestId('workspace-view-stores-now')).toHaveCount(0);
 await expect(rail.getByTestId('board-other-assign-errors')).toHaveCount(0);
 await expect(rail.getByTestId('board-other-exceptions')).toHaveCount(0);
 await expect(page.getByTestId('transfer-HT-100145')).toBeVisible();
 expect(requested.some(url=>url.includes('/admin/operations/board') || url.includes('/admin/order-exceptions/summary'))).toBe(false);
});
