# 00 — جرد قواعد العمل (مراجَع على الكود)

> مراجَع على `main` @ `3a6044d` يوم 10 ديسمبر 2026. المسارات من جذر الريبو. `be/` = `apps/backend/src/modules/`، `dash/` = `apps/dashboard/`.
> العلامات: ✅ موجود ومتأكَّد · ⚙️ محتاج إعداد · 🕓 قديم · 📝 مقترح مش معتمد · ⛔ فجوة.
> القرارات: `PD-xxx` في `docs/PRODUCT_DECISIONS.md`، و`Rxx` في `docs/launch/HATLY_FINAL_DECISION_REGISTER_2026-11-06.RECOVERED.md`.

## BR-ORD — دورة حياة الطلب

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-ORD-01 | حالات الطلب: PENDING, CONFIRMED, PREPARING, READY_FOR_PICKUP, ASSIGNED_TO_DRIVER, PICKED_UP, ON_THE_WAY, DELIVERED, CANCELLED, FAILED_DELIVERY, COLLECTED | ✅ | `be/orders/order-status.enum.ts` |
| BR-ORD-02 | الانتقالات المسموحة ومين يعملها (المتجر، الإدارة، المندوب، السيستم) محكومة بجدول واحد | ✅ | `be/orders/order-state-machine.service.ts` |
| BR-ORD-03 | المندوب مايقدرش يرجّع طلب اتسند له؛ الإدارة بس ترجّعه من ASSIGNED_TO_DRIVER لـ READY_FOR_PICKUP (R17). في تطبيق المندوب زرار اتصال بالدعم | ✅ | نفس الملف، R17 |
| BR-ORD-04 | الطلب من كذا متجر بيتقسم «أجزاء» (segments)؛ كل جزء له حالة: PENDING, CONFIRMED, PREPARING, READY_FOR_PICKUP, PICKED_UP, CANCELLED | ✅ | `be/orders/order-segment*.ts` |
| BR-ORD-05 | الطلب من كذا متجر شغّال بس لو `MULTI_VENDOR_ORDERS_ENABLED` مفعّل، وإلا الدفع بيرفض (MULTI_VENDOR_ORDERS_DISABLED) | ⚙️ | `be/orders/checkout/checkout-planner.service.ts`، Settings › orders |
| BR-ORD-06 | رفض جزء متجر محتاج سبب (لحد 500 حرف) وبيظهر للعميل؛ الإجمالي بيتحسب تاني؛ رسوم التوصيل الأساسية ثابتة؛ خصم الجزء ده بيرجع؛ رفض آخر جزء = إلغاء الطلب كله واسترداده؛ العميل بيوصله إشعار ORDER_PART_CANCELLED | ✅ | `be/orders/order-segment-cancellation.service.ts`، PD-002/003/013/014 |
| BR-ORD-07 | الإجمالي بعد رفض جزء = مجموع الأجزاء الشغّالة + رسوم التوصيل الأساسية (ثابتة) + رسوم المتجر الإضافي × (عدد الأجزاء الشغّالة − 1) − خصومات الأجزاء الشغّالة | ✅ | PD-013 |
| BR-ORD-08 | التشغيل يقدر يقبل/يحضّر/يجهّز/يرفض جزء **نيابة عن المتجر** (صلاحية MANAGE_ORDER_FULFILMENT)، وكل حاجة بتتسجل باسمه مع علامة «نيابةً عن البائع» | ✅ | `PATCH admin/orders/segments/:id/status`، `dash/components/operations/SegmentOperations.tsx` |
| BR-ORD-09 | القبول الأوتوماتيك لكل فرع (`auto_accept_enabled`)؛ لو مش أوتوماتيك وعدّى 5 دقايق بيطلع تنبيه ACCEPTANCE_OVERDUE | ✅ | `be/notifications/ops-alerts.service.ts` |
| BR-ORD-10 | المنتج الناقص: المتجر أو التشغيل يعلّم المنتج «مش متوفر»؛ العميل يختار **يكمل من غيره** (CONTINUE_WITHOUT) أو **يلغي** (CANCEL_ORDER)، من التطبيق أو بالتليفون/واتساب (التشغيل يسجّل). **مفيش مهلة؛ السكوت مش موافقة؛ مفيش استبدال** | ✅ | `be/orders/exceptions/*`، PD-016 C |
| BR-ORD-11 | شيل منتج مسموح لحد قبل ASSIGNED_TO_DRIVER | ✅ | نفس الملف |
| BR-ORD-12 | حالات بتتساب لإنسان (السيستم مايقدرش يحسبها): ORDER_WOULD_BE_EMPTY, SEGMENT_WOULD_BE_EMPTY, DISCOUNT_RECALCULATION_NOT_DEFINED, ITEM_AMOUNT_UNKNOWN, SECOND_REFUND_ON_SEGMENT_REQUIRES_REVIEW, ORDER_NOT_EDITABLE | ✅ | نفس الملف |
| BR-ORD-13 | الاستثناءات (Exceptions): أنواع ITEM_UNAVAILABLE, VENDOR_NO_RESPONSE, DELAYED_PREPARATION, CUSTOMER_CONTACT, VENDOR_CONTACT, PAYMENT_ISSUE, SUPERVISOR_REVIEW, OTHER؛ حالات OPEN, AWAITING_CUSTOMER, AWAITING_OPERATIONS, ESCALATED, RESOLVED, WITHDRAWN؛ إجراءات: ملاحظة، تصعيد، إسناد لموظف، حل، طلب إجراء من المتجر | ✅ | `be/orders/exceptions/*`، صفحة «الاستثناءات» |
| BR-ORD-14 | فتح استثناء يدوي من الموظف (لشكوى مثلاً) | ⛔ | مفيش endpoint — شوف F-01 |
| BR-ORD-15 | تعديل العنوان أو المنتجات (إضافة) أو طريقة التوصيل من الإدارة بعد الطلب | ⛔ | مفيش endpoint — F-03 |
| BR-ORD-16 | الفرع المقفول / برا المواعيد / مقفول مؤقتاً بيرفض الطلب في الدفع: BRANCH_CLOSED, BRANCH_OUTSIDE_OPENING_HOURS, BRANCH_TEMPORARILY_CLOSED, BRANCH_UNAVAILABLE | ✅ | `checkout-planner.service.ts` |
| BR-ORD-17 | فتح/قفل الفرع من «المتاجر الآن» محتاج OPEN_CLOSE_VENDOR_BRANCHES | ✅ | `dash/app/(admin)/stores-now` |
| BR-ORD-18 | الاستلام من الفرع (Pickup): كاش بس (PICKUP_CASH_ONLY)؛ مش متاح لهاتلي/وصّلي (PICKUP_NOT_AVAILABLE_FOR_SERVICE)؛ من READY_FOR_PICKUP لـ COLLECTED بإيد المتجر أو الإدارة («Mark collected») | ✅ | `checkout-planner.service.ts`، `order-state-machine.service.ts` |
| BR-ORD-19 | الطلبات المجدولة (لمعاد بعدين) | ⛔ | مش متبني — F-12 |

## BR-SPC — الطلبات الخاصة والتسعير

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-SPC-01 | المنتج بالوزن: المبلغ النهائي = تقريب(سعر الكيلو × الجرامات ÷ 1000)؛ أول واحد يسجّل الوزن (المندوب أو المتجر) هو اللي بيتعتمد؛ لازم يكون في حدود ±500 جرام من المطلوب (WEIGHT_OUTSIDE_MARGIN)؛ **مفيش موافقة من العميل**؛ بيظهر سطر «تعديل الوزن» | ✅ | PD-016 A / C4 |
| BR-SPC-02 | المندوب مايقدرش يستلم من غير وزن متسجّل (WEIGHT_NOT_RECORDED) | ✅ | pickup gate |
| BR-SPC-03 | المنتج بالوزن مايتدفعش بالمحفظة (WALLET_NOT_ALLOWED_FOR_WEIGHTED_ORDER) ولا بالتحويل (MANUAL_TRANSFER_NOT_ALLOWED_FOR_WEIGHTED_ORDER) | ✅ | `checkout-planner.service.ts` |
| BR-SPC-04 | أي منتج من غير سعر (هاتلي من مكان، طلب خاص من متجر/bubble) = كاش بس (ELECTRONIC_PAYMENT_NOT_ALLOWED_FOR_UNPRICED_ORDER) | ✅ | نفس الملف |
| BR-SPC-05 | وصّلي لمكان مش «من غير سعر»: كاش أو تحويل مسموح؛ المحفظة لأ | ✅ | نفس الملف |
| BR-SPC-06 | المحفظة ممنوعة لأي سلة فيها هاتلي/وصّلي/bubble (WALLET_NOT_ALLOWED_FOR_UNPRICED_ORDER) | ✅ | نفس الملف |
| BR-SPC-07 | تسعير هاتلي: التشغيل يسعّر كل منتج (`POST admin/orders/items/:itemId/confirm-price`) بصلاحية MANAGE_HATLY_SERVICE_PRICING (**مش في أي قالب — بتتدّي لشخص بالاسم**)؛ المتجر يقدر يسعّر الطلب الخاص بتاعه | ✅ ⚙️ | PD-017 |
| BR-SPC-08 | لما آخر منتج يتسعّر، العميل يجيله ORDER_PRICE_READY ويوافق أو يرفض خلال PRICE_CONFIRMATION_WINDOW_MINUTES (الافتراضي 10، المسموح 2–120) | ⚙️ | Settings › orders، PD-017 |
| BR-SPC-09 | رفض السعر = إلغاء بسبب PRICE_DECLINED؛ عدم الرد في المهلة = إلغاء أوتوماتيك بسبب PRICE_NOT_CONFIRMED | ✅ | PD-017 |
| BR-SPC-10 | مفيش حاجة بتتحرك (تحضير/توزيع) قبل موافقة العميل على السعر | ✅ | gate PRICE_NOT_CONFIRMED |
| BR-SPC-11 | المندوب **مابقاش بيحدد السعر**؛ لو السعر في المحل مختلف بيكلم التشغيل بالتليفون | ✅ | PD-017 |
| BR-SPC-12 | عند الاستلام بيتسجّل إن هاتلي مديونة للمندوب بتمن البضاعة (DRIVER_REIMBURSEMENT_OWED) | ✅ | settlement |
| BR-SPC-13 | تعديل السعر بعد ما العميل وافق | ⛔ | مفيش مسار — F-09 |

## BR-PAY — الدفع

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-PAY-01 | ONLINE (بوابة دفع) مرفوض (ONLINE_PAYMENT_NOT_AVAILABLE) — **مفيش بوابة دفع** | ⛔ | `checkout-planner.service.ts` |
| BR-PAY-02 | PAY_AT_DELIVERY مرفوض للطلبات الجديدة (PAY_AT_DELIVERY_NOT_AVAILABLE، R20)؛ موجود في طلبات قديمة بس، وفي التقفيل بيتساب «مش محسوم» (LEGACY_PAY_AT_DELIVERY) | 🕓 | `be/orders/order-payment-method.ts`، `settlement-closing.service.ts` |
| BR-PAY-03 | COD: المندوب بيحصّل كاش من العميل | ✅ | |
| BR-PAY-04 | التحويل اليدوي (MANUAL_TRANSFER) محتاج MANUAL_TRANSFER_DESTINATION و CUSTOMER_SERVICE_WHATSAPP_NUMBER (وإلا MANUAL_TRANSFER_NOT_CONFIGURED)، والأرقام لكل تطبيق في MANUAL_TRANSFER_METHOD_NUMBERS؛ الطرق: INSTAPAY, VODAFONE_CASH, ORANGE_CASH, ETISALAT_CASH, WE_PAY حسب CHECKOUT_ENABLED_ELECTRONIC_METHODS | ⚙️ | Settings › payments |
| BR-PAY-05 | العميل يضغط «بعت التحويل» → الدفع يبقى UNDER_REVIEW أوتوماتيك | ✅ | `be/payments/*` |
| BR-PAY-06 | الموافقة/الرفض من UNDER_REVIEW بس؛ **قرار يا أبيض يا أسود — مفيش خانة «المبلغ اللي وصل»** | ✅ ⛔ | `admin-manual-transfer.controller.ts` (approve/reject) |
| BR-PAY-07 | الرفض سببه اختياري و**مابيلغيش الطلب**؛ التشغيل يلغي بسبب PAYMENT_NOT_VERIFIED | ✅ | نفس الملف |
| BR-PAY-08 | قبل ما العميل يبعت (PENDING) يقدر يغيّر تطبيق التحويل أو يحوّل لـ COD من التطبيق (`POST orders/:orderId/payment-method`) | ✅ | |
| BR-PAY-09 | التحضير والتوزيع متقفلين لحد PAID (PAYMENT_NOT_APPROVED)؛ الوقت المتوقع بيظهر «غير متاح» | ✅ | payment gate |
| BR-PAY-10 | R21: إلغاء أوتوماتيك للتحويل اللي ماتراجعش بعد MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES — **مقفول لو الإعداد فاضي**؛ لو العميل بعت فلوس، حقه في الاسترداد بيفضل متسجّل | ⚙️ | `manual-transfer-expiry.service.ts` |
| BR-PAY-11 | PD-004: لو الطلب اتلغى والتحويل لسه ماتراجعش، بيتسجّل «استرداد معلّق» بالمبلغ؛ يتحول لاسترداد حقيقي لو اتوافق على التحويل، ويتلغي لو اترفض | ✅ | `manual-transfer-refund.service.ts` |
| BR-PAY-12 | المحفظة ممكن تدفع جزء + COD أو + تحويل؛ مع التحويل، سطر الدفع بيبقى بالباقي بس | ✅ | PD-001 |
| BR-PAY-13 | ترتيب الدفع: رصيد هاتلي (credit) ← المحفظة ← الباقي | ✅ | PD-024 |
| BR-PAY-14 | رصيد محفظة مش كفاية = WALLET_INSUFFICIENT_BALANCE | ✅ | |
| BR-PAY-15 | تغيير طريقة الدفع من الإدارة | ⛔ | F-04 |
| BR-PAY-16 | كشف الدفع المكرر أو التحويل الزيادة/الناقص | ⛔ (الزيادة والمكرر) · ⏳ الناقص اتبنى (F-06) | F-05، F-06 |

## BR-DLV — التوزيع والتوصيل

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-DLV-01 | التوزيع الأوتوماتيك لو AUTOMATIC_DISPATCH_ENABLED؛ وإلا تنبيهات: NO_ELIGIBLE_DRIVER, AUTO_ASSIGN_DISABLED, ASSIGNMENT_ERROR, DRIVER_NOT_RESPONDING, ACKNOWLEDGEMENT_OVERDUE | ⚙️ | Settings › dispatch، `ops-alerts.service.ts` |
| BR-DLV-02 | R16: المندوب لازم يأكّد خلال DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES (الافتراضي 5)؛ لو اتأخر = **تنبيه بس، مفيش نقل أوتوماتيك** | ⚙️ | R16 |
| BR-DLV-03 | إسناد/إعادة إسناد يدوي (`assign-driver` / `reassign-driver`) بصلاحية ASSIGN_REASSIGN_ORDERS؛ تخطّي تحذير السعة/المنطقة محتاج OVERRIDE_DISPATCH | ✅ | `DispatchAction` في صفحة الطلب |
| BR-DLV-04 | الاستلام المبكر لكل متجر (PD-027 D)؛ المندوب يعلّم كل متجر «اتستلم» | ✅ | |
| BR-DLV-05 | أسباب فشل التوصيل من المندوب: CUSTOMER_UNREACHABLE, CUSTOMER_REFUSED, ADDRESS_NOT_FOUND, UNSAFE_LOCATION, VEHICLE_ISSUE, OTHER | ✅ | driver app |
| BR-DLV-06 | صورة إثبات التسليم اختيارية | ✅ | |
| BR-DLV-07 | حد تحذير/حد أقصى للكاش مع المندوب: DRIVER_CASH_WARNING_MINOR / DRIVER_CASH_CAP_MINOR | ⚙️ | Settings |
| BR-DLV-08 | ورديات المندوب: بداية/نهاية، «وقف طلبات جديدة»، المشرف يقفل الوردية بالقوة، 30 دقيقة سكوت = offline | ✅ | |
| BR-DLV-09 | ملاحظة للمندوب على الطلب (`PATCH admin/orders/:id/driver-note`) | ✅ | صفحة الطلب |
| BR-DLV-10 | فشل التوصيل نهائي؛ القرار بيتسجّل مرة واحدة: RESOLVED_NO_REFUND أو REFUND_CUSTOMER (+ مبلغ، هل محتاج مراجعة للمندوب، ملاحظات)؛ التنفيذ: التحويل (لو PAID) الأول بعدين المحفظة، بحد أقصى؛ COD = مفيش حاجة ترجع؛ **رصيد هاتلي مابيرجعش أوتوماتيك**؛ مفيش رجوع للمخزن ولا تغيير حالة | ✅ | `be/.../failed-delivery-resolution/*`، R36 |
| BR-DLV-11 | زرار في لوحة الإدارة يحط الطلب FAILED_DELIVERY | ⏳ | اتبنى، مستني الإصدار — `POST admin/orders/:id/failed-delivery` (F-07) |
| BR-DLV-12 | إعادة توصيل بعد الفشل | ⛔ | F-08 |
| BR-DLV-13 | خطوة «المندوب وصل» عند العميل | ⛔ | F-10 |
| BR-DLV-14 | تغيير عنوان التوصيل بعد الطلب | ⛔ | F-03 |

## BR-REF — الإلغاء والاسترداد

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-REF-01 | العميل يلغي الطلب **كله** وهو في PENDING / CONFIRMED / PREPARING / READY_FOR_PICKUP / ASSIGNED_TO_DRIVER (R3/R40 — PD-005/006/014 اتعلّموا OVERRIDDEN) | ✅ | `be/orders/customer-cancellation-rule.ts` |
| BR-REF-02 | جزء خدمة هاتلي مايتلغيش من العميل بعد ما المندوب سجّل إنه اشترى | ✅ | نفس الملف |
| BR-REF-03 | الإدارة تلغي في نفس الحالات بصلاحية MANAGE_ORDER_ISSUES؛ الأسباب: CUSTOMER_REQUEST, VENDOR_UNAVAILABLE, OUT_OF_STOCK, PAYMENT_ISSUE, FRAUD_SUSPECTED, OPERATIONAL_ISSUE, OTHER, PAYMENT_NOT_VERIFIED, PRICE_NOT_CONFIRMED, PRICE_DECLINED؛ نص لحد 500 حرف | ✅ | `admin-order-extras.service.ts` |
| BR-REF-04 | بعد الاستلام (PICKED_UP) مفيش إلغاء — يمشي مسار فشل التوصيل | ✅ | state machine |
| BR-REF-05 | نتيجة الإلغاء بتقول: اترد للمحفظة كام، استرداد تحويل اتسجّل كام، استرداد معلّق كام، خصم رجع، استخدامات عرض اترجعت | ✅ | cancellation outcome |
| BR-REF-06 | استرداد المحفظة فوري (ORDER_REFUND) | ✅ | |
| BR-REF-07 | استرداد التحويل = **التزام بيتسجّل** (MANUAL_TRANSFER_REFUND_RECORDED)؛ بعدين حد يحوّل برا السيستم ويضغط «Mark as sent» (مع ملاحظة) وبعدين «Customer notified»؛ صفحة «المستردات» بتعرض اللي لسه ماتبعتش | ✅ | `admin-manual-transfer.controller.ts` |
| BR-REF-08 | COD: مفيش حاجة اتحصّلت = مفيش حاجة ترجع | ✅ | |
| BR-REF-09 | الترتيب في الاسترداد: الدفع الخارجي الأول، المحفظة تاني، رصيد هاتلي آخر حاجة | ✅ | PD-001، `manual-transfer-refund.service.ts` |
| BR-REF-10 | رصيد هاتلي بيرجع مع الإلغاء (الأقرب انتهاء الأول)، ومابيرجعش مع فشل التوصيل | ✅ | `be/promotions/hatly-credit.service.ts` |
| BR-REF-11 | استرداد تحويل يدوي (`admin/manual-transfer-payments/:paymentId/refund`) للدفع اللي PAID بس؛ **مرة واحدة لكل دفع** (idempotency key ثابت) | ✅ | `manual-transfer-refund.service.ts` |
| BR-REF-12 | المبلغ في الاسترداد اليدوي **مش متقفل** على مبلغ الدفع في الكود | ⛔ | F-15 — راجع في QA |
| BR-REF-13 | تعويض المتجر أو المندوب كقيد في السيستم | ⛔ | R3/R45 سياسة معتمدة بس مفيش قيد — F-02 |

## BR-WAL — المحفظة ورصيد هاتلي

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-WAL-01 | أنواع حركات المحفظة: LOYALTY_REDEMPTION, ADMIN_CREDIT, DRIVER_CASH_REMAINDER, ORDER_PAYMENT, ORDER_REFUND, ADJUSTMENT, EXPIRATION | ✅ | wallet ledger |
| BR-WAL-02 | مفيش شحن محفظة ومفيش تحويل بين العملاء | ⛔ | F-11 |
| BR-WAL-03 | تعديل محفظة: الأسباب GOODWILL, SERVICE_FAILURE, PAYMENT_CORRECTION, PROMOTION_CORRECTION, OTHER؛ بيتطبق علطول لحد WALLET_ADJUSTMENT_APPROVAL_THRESHOLD_MINOR (افتراضي 5000 = 50 جنيه)؛ فوقه لازم حد تاني معاه WALLET_ADJUST_APPROVE يوافق؛ الحد الأقصى WALLET_ADJUSTMENT_MAX_MINOR (افتراضي 1000 جنيه)؛ مايقلّش عن صفر | ✅ ⚙️ | `admin/customers/:id/wallet/adjustments`، الحدود من متغيرات البيئة |
| BR-WAL-04 | باقي الكاش: المندوب يسجّل الكاش اللي استلمه؛ الباقي = الكاش − الإجمالي؛ الإدارة توافق/ترفض في «باقي النقد» → يتضاف للمحفظة | ✅ | Cash Remainders |
| BR-WAL-05 | تحويل نقاط الولاء لفلوس في المحفظة (`loyalty/convert`) **مسموح** وتتصرف في الطلبات؛ النقاط مابتنتهيش وبتتكسب من طلبات المتاجر بس. القسائم/رصيد هاتلي **مايتحولوش** للمحفظة (بينتهوا، والمحفظة لأ) — R24 اتصحح 10-12-2026 | ✅ | F-13 |
| BR-WAL-06 | رصيد هاتلي (Hatly credit): رصيد منفصل، مايتسحبش، بينتهي بعد N يوم؛ بيدفع الإجمالي شامل التوصيل بعد الخصومات وقبل المحفظة؛ بيتطبق من «قسائمي» بس (كتابة الكود = PROMO_CREDIT_USE_MY_VOUCHERS)؛ مش لهاتلي/وصّلي/الاستلام/المنتجات من غير سعر؛ العرض الموقوف بيجمّده؛ في حد ميزانية | ✅ | `hatly-credit.service.ts`، PD-024 B |

## BR-PRM — العروض

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-PRM-01 | أكواد رفض الكوبون: PROMO_NOT_IN_ZONE, PROMO_NOT_FOUND, PROMO_NOT_ACTIVE, PROMO_EXPIRED, PROMO_NOT_STARTED, PROMO_NOT_IN_SCOPE, PROMO_MIN_SUBTOTAL, PROMO_CUSTOMER_LIMIT, PROMO_USAGE_LIMIT, PROMO_BUDGET_EXHAUSTED, PROMO_NEW_CUSTOMERS_ONLY, PROMO_NOTHING_TO_DISCOUNT, PROMO_NOT_COMBINABLE, PROMO_PRICE_PENDING, PROMO_ORDER_LIMIT_REACHED, PROMO_VERIFICATION_REQUIRED, PROMO_APP_UPDATE_REQUIRED, PROMO_DEVICE_ALREADY_USED, PROMO_JUST_RAN_OUT, COUPON_CONFLICTS_WITH_OFFER, PROMO_CREDIT_USE_MY_VOUCHERS | ✅ | `be/promotions/*` |
| BR-PRM-02 | التجميع: عرض توصيل واحد + عرض منتجات واحد (+ المحفظة) بحد أقصى | ✅ | |
| BR-PRM-03 | القسائم: من pool، QR، صالحة 15 دقيقة، واحدة لكل عميل/رقم | ✅ | |
| BR-PRM-04 | عروض العملاء الجدد محتاجة تأكيد التسجيل (العملاء › التحقق من التسجيلات) | ✅ | |
| BR-PRM-05 | تمويل الخصم (PD-027 A): على المتجر (المندوب يدفع للمتجر المبلغ بعد الخصم)، على هاتلي (المتجر ياخد كامل)، مشترك (المتجر عليه نسبته في التقفيل)؛ العمولة على المبلغ قبل الخصم | ✅ | PD-027 A |

## BR-FIN — المالية والتقفيل

| رقم | القاعدة | الحالة | المصدر |
|---|---|---|---|
| BR-FIN-01 | تقفيل المندوب بيقفل طلبات DELIVERED؛ الحالات اللي مش محسومة بتترحّل: RATE_UNDEFINED, LEGACY_PAY_AT_DELIVERY, AMOUNT_DUE_MISSING, CHANGE_PENDING_REVIEW | ✅ | `be/finance/settlement-closing.service.ts` |
| BR-FIN-02 | صافي المندوب = (رسوم التوصيل − العمولة) + تمن البضاعة اللي دفعه − الكاش اللي معاه − الباقي اللي احتفظ بيه. موجب = هاتلي تدفع له | ✅ | `courier-settlement-math.ts` |
| BR-FIN-03 | تقفيل المتجر = العمولة المستحقة + نصيبه في الخصومات المشتركة؛ **مفيش مقاصة** (R32) | ✅ | R32 |
| BR-FIN-04 | الدفعات بتتسجل أو تتلغي بصلاحية MANAGE_SETTLEMENT_PAYMENTS؛ دفعة أكبر من المستحق محتاجة APPROVE_SETTLEMENT_OVERPAYMENT | ✅ | permission catalog |
| BR-FIN-05 | الخصم على هاتلي بيتسجل HATLY_FUNDED_OFFER_DISCOUNT_RECORDED / _RESTORED؛ الصافي = المسجّل − المسترجع | ✅ | PD-027 |
| BR-FIN-06 | عُهدة المندوب (cash float) وسلف الموظفين موجودين | ✅ | Employee Loans |
