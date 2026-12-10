# B — الفهرس السريع

> **ملف متولّد أوتوماتيك** من ملفات A بـ `python3 docs/operations-kb/build_index.py` — ماتعدّلوش بإيدك.
> دوّر بـ Ctrl+F (أو ⌘F) بأي كلمة: «تحويل ناقص»، «العميل مش بيرد»، «UNDER_REVIEW»…

**عدد السيناريوهات:** 99

## ORD — إدارة الطلبات (19)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [ORD-01](A1_ORD_ORDERS.md#ord-01) | استلام طلب جديد | ✅ | طلب جديد, NEW_ORDER, قيد الانتظار, PENDING, لوحة التشغيل, تنبيه, أول ما الطلب يوصل |
| [ORD-02](A1_ORD_ORDERS.md#ord-02) | طلب من متجر واحد | ✅ | متجر واحد, single store, طلب عادي, مطعم, سوبر ماركت, دورة الطلب |
| [ORD-03](A1_ORD_ORDERS.md#ord-03) | طلب من أكتر من متجر | ✅ ⚙️ (لازم `MULTI_VENDOR_ORDERS_ENABLED` يكون مفعّل) | كذا متجر, multi-store, multi vendor, أجزاء, segments, أكتر من محل, رسوم متجر إضافي |
| [ORD-04](A1_ORD_ORDERS.md#ord-04) | قبول المتجر أو رفضه للطلب | ✅ | قبول, رفض, accept, reject, المتجر رفض, سبب الرفض, نيابة عن المتجر |
| [ORD-05](A1_ORD_ORDERS.md#ord-05) | متجر رفض جزء من طلب فيه كذا متجر | ✅ | رفض جزء, partial rejection, ORDER_PART_CANCELLED, الإجمالي اتغير, رسوم توصيل, خصم رجع |
| [ORD-06](A1_ORD_ORDERS.md#ord-06) | منتجات مش متوفرة | ✅ (من المتجر) · ⏳ (من لوحة الإدارة «منتج غير متاح (نيابة عن المتجر)…» بعد الإصدار الجاي — F-16) | منتج ناقص, غير متاح, unavailable, خلصان, مش موجود, الاستمرار بدونها, CONTINUE_WITHOUT, بديل, استبدال |
| [ORD-07](A1_ORD_ORDERS.md#ord-07) | العميل عايز يعدّل الطلب | ⛔ (مفيش تعديل من لوحة الإدارة — F-03، F-04) | تعديل, أضيف منتج, أشيل منتج, أغيّر العنوان, أغيّر الدفع, modify order, change order |
| [ORD-08](A1_ORD_ORDERS.md#ord-08) | تأخير في التحضير | ✅ | تأخير, اتأخر, PREPARATION_LATE, التحضير متأخر, الجاهزية المتوقعة, delayed preparation |
| [ORD-09](A1_ORD_ORDERS.md#ord-09) | المتجر مقفول | ✅ | مقفول, مغلق, BRANCH_CLOSED, برا المواعيد, مقفول مؤقتاً, المتاجر الآن, فتح الفرع |
| [ORD-10](A1_ORD_ORDERS.md#ord-10) | طلبات الاستلام من الفرع (Pickup) | ✅ | استلام من الفرع, pickup, takeaway, Mark collected, COLLECTED, تم الاستلام من الفرع, كاش في الفرع |
| [ORD-11](A1_ORD_ORDERS.md#ord-11) | المتجر مش بيرد / القبول متأخر | ✅ | المتجر مش بيرد, ACCEPTANCE_OVERDUE, القبول متأخر, VENDOR_NO_RESPONSE, 5 دقايق, محدش قبل |
| [ORD-12](A1_ORD_ORDERS.md#ord-12) | التعامل مع قائمة «الاستثناءات» | ✅ | استثناءات, exceptions, حالة, تعيين لي, تصعيد, بانتظار العميل, معزولة, تحتاج إلى شخص |
| [ORD-13](A1_ORD_ORDERS.md#ord-13) | المتجر مش عارف يستخدم التطبيق (إجراء نيابة عنه) | ✅ | نيابة عن المتجر, on behalf, المتجر مش عارف, التطبيق واقع عند المتجر, واتساب للمتجر, Send to the store on WhatsApp |
| [ORD-14](A1_ORD_ORDERS.md#ord-14) | العميل ماجاش يستلم طلب الاستلام من الفرع | ✅ (الإلغاء) · 📝 (المهلة والتعامل مع الأكل المتحضّر) | العميل ماجاش, pickup no show, ماستلمش من الفرع, طلب متساب, جاهز ومحدش استلم |
| [ORD-15](A1_ORD_ORDERS.md#ord-15) | تأكيد الطلب مع المتجر على واتساب | ✅ (الرسالة والأرقام) · ⛔ (رد المتجر مابيتسجّلش لوحده — F-44) | واتساب, WhatsApp, رسالة للمتجر, إرسال للمتجر على واتساب, تأكيد الطلب, نسخ الرسالة, المتجر مالوش تطبيق |
| [ORD-16](A1_ORD_ORDERS.md#ord-16) | طريقة قبول الطلبات في الفرع (تلقائي / المتجر / هاتلي) | ✅ | قبول تلقائي, AUTO, VENDOR, HATLY, هاتلي تقبل نيابة عنه, acceptance mode, المتجر مابيقبلش, إعداد الفرع |
| [ORD-17](A1_ORD_ORDERS.md#ord-17) | الفرع توصيل بس أو استلام بس، ومواعيده | ✅ | توصيل بس, استلام بس, pickup مش متاح, التوصيل مش متاح, مواعيد الفرع, 24 ساعة, مقفول يوم, VENDOR_DELIVERY_DISABLED |
| [ORD-18](A1_ORD_ORDERS.md#ord-18) | إعدادات الفرع ناقصة (تليفون، وقت تجهيز، عمولة) | ✅ · ⚙️ | مفيش رقم للمتجر, مفيش وقت تجهيز, مفيش وقت متوقع, العمولة مش متسجلة, إعداد ناقص, فرع جديد |
| [ORD-19](A1_ORD_ORDERS.md#ord-19) | متجر عنده مندوبين خاصين بيه | ⛔ (الإعداد بيتسجّل بس — الطريقة نفسها مش متبنية، F-45) | مندوبين المتجر, توصيل المتجر, has own drivers, المتجر بيوصّل بنفسه |

## SPC — الطلبات الخاصة والتسعير (10)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [SPC-01](A2_SPC_SPECIAL_PRICING.md#spc-01) | طلب فيه منتجات بالوزن | ✅ | وزن, ميزان, كيلو, جرام, weighted, تعديل الوزن, WEIGHT_NOT_RECORDED, لحمة, فراخ, خضار |
| [SPC-02](A2_SPC_SPECIAL_PRICING.md#spc-02) | طلب خاص من متجر مسجّل (Custom request) | ✅ | طلب خاص, custom request, bubble, طلب مش في المنيو, من غير سعر, المتجر يسعّر |
| [SPC-03](A2_SPC_SPECIAL_PRICING.md#spc-03) | خدمة «هاتلي من مكان» (Hatly Service) | ✅ ⚙️ (التسعير محتاج صلاحية بتتدّي بالاسم) | هاتلي من مكان, Hatly Service, BUY_FROM_PLACE, المندوب يشتري, تسعير, صيدلية, أي محل |
| [SPC-04](A2_SPC_SPECIAL_PRICING.md#spc-04) | خدمة «وصّلي لمكان» (Wasally) | ✅ | وصّلي لمكان, Wasally, DELIVER_TO_PLACE, توصيل شنطة, توصيل حاجة, من مكان لمكان |
| [SPC-05](A2_SPC_SPECIAL_PRICING.md#spc-05) | العميل يأكّد السعر | ✅ ⚙️ (المهلة من الإعدادات) | تأكيد السعر, ORDER_PRICE_READY, موافقة, accept price, السعر جاهز, PRICE_CONFIRMATION_WINDOW_MINUTES, مهلة |
| [SPC-06](A2_SPC_SPECIAL_PRICING.md#spc-06) | العميل رفض السعر | ✅ | رفض السعر, PRICE_DECLINED, غالي, decline, مش موافق على السعر |
| [SPC-07](A2_SPC_SPECIAL_PRICING.md#spc-07) | العميل ماردّش في مهلة تأكيد السعر | ✅ ⚙️ | ماردّش, مهلة, PRICE_NOT_CONFIRMED, إلغاء أوتوماتيك, timeout, السعر ماتأكدش |
| [SPC-08](A2_SPC_SPECIAL_PRICING.md#spc-08) | فرق بين السعر المتوقع والسعر الفعلي | ✅ (المندوب يبلّغ بالتليفون) · ⛔ (تعديل السعر بعد موافقة العميل — F-09) | فرق سعر, السعر اختلف, المحل غلّى, actual price, المندوب لقى السعر, DRIVER_REIMBURSEMENT_OWED |
| [SPC-09](A2_SPC_SPECIAL_PRICING.md#spc-09) | الوزن برا الحدود المسموحة | ✅ (السيستم بيرفض) · 📝 (التعامل) | WEIGHT_OUTSIDE_MARGIN, وزن زيادة, وزن ناقص, 500 جرام, مش عارف أسجّل الوزن |
| [SPC-10](A2_SPC_SPECIAL_PRICING.md#spc-10) | إلغاء «هاتلي من مكان» بعد ما المندوب اشترى | ✅ (المنع) · 📝 (مين يتحمل التكلفة) | المندوب اشترى, العميل لغى بعد الشراء, ad_hoc_purchase, مش عارف ألغي, بضاعة متشترية |

## PAY — المدفوعات والتحصيل (15)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [PAY-01](A3_PAY_PAYMENTS.md#pay-01) | الدفع كاش عند الاستلام (COD) | ✅ | كاش, COD, نقدي, الدفع عند الاستلام, المندوب يحصّل, فكة |
| [PAY-02](A3_PAY_PAYMENTS.md#pay-02) | التحويل الإلكتروني اليدوي | ✅ ⚙️ (لازم الإعدادات تكون مظبوطة) | تحويل, انستاباي, InstaPay, فودافون كاش, أورانج كاش, اتصالات كاش, وي باي, MANUAL_TRANSFER, رقم التحويل |
| [PAY-03](A3_PAY_PAYMENTS.md#pay-03) | مراجعة التحويلات الإلكترونية | ✅ | مراجعة التحويل, UNDER_REVIEW, قيد المراجعة, موافقة, Approve, OPS_TRANSFER_TO_VERIFY, التحقق من التحويلات |
| [PAY-04](A3_PAY_PAYMENTS.md#pay-04) | رفض تحويل إلكتروني | ✅ | رفض التحويل, REJECTED, مرفوض, التحويل ماوصلش, Reject, PAYMENT_NOT_VERIFIED |
| [PAY-05](A3_PAY_PAYMENTS.md#pay-05) | العميل حوّل أقل من المطلوب | ⛔ دلوقتي (السيستم مالوش طريقة تتعامل مع مبلغ ناقص) · ⏳ اتبنى ومستني الإصدار (F-06) | تحويل ناقص, مبلغ ناقص, حوّل أقل, underpayment, فرق |
| [PAY-06](A3_PAY_PAYMENTS.md#pay-06) | العميل حوّل أكتر من المطلوب | ⛔ (مفيش طريقة تسجّل الزيادة — F-06) · 📝 (الإجراء) | تحويل زيادة, مبلغ زيادة, حوّل أكتر, overpayment, يرجعلي الباقي |
| [PAY-07](A3_PAY_PAYMENTS.md#pay-07) | العميل حوّل على رقم غلط | 📝 (مفيش مسار في السيستم) | رقم غلط, حساب غلط, حوّلت لحد تاني, wrong account, مش رقمكم |
| [PAY-08](A3_PAY_PAYMENTS.md#pay-08) | الدفع كله من المحفظة | ✅ | محفظة, wallet, رصيد, الدفع بالمحفظة, WALLET_INSUFFICIENT_BALANCE |
| [PAY-09](A3_PAY_PAYMENTS.md#pay-09) | جزء من المحفظة + الباقي كاش | ✅ | محفظة وكاش, partial wallet, الباقي كاش, دفع جزئي |
| [PAY-10](A3_PAY_PAYMENTS.md#pay-10) | جزء من المحفظة + الباقي تحويل | ✅ | محفظة وتحويل, wallet transfer, الباقي تحويل, partial wallet transfer |
| [PAY-11](A3_PAY_PAYMENTS.md#pay-11) | تغيير طريقة الدفع | ✅ (من العميل في حالات محدودة) · ⛔ (من الإدارة — F-04) | تغيير الدفع, أغير لكاش, أغير التطبيق, change payment method, من تحويل لكاش |
| [PAY-12](A3_PAY_PAYMENTS.md#pay-12) | رصيد هاتلي الترويجي (Hatly credit) | ✅ | رصيد هاتلي, Hatly credit, رصيد ترويجي, قسائمي, My vouchers, PROMO_CREDIT_USE_MY_VOUCHERS, رصيد هدية |
| [PAY-13](A3_PAY_PAYMENTS.md#pay-13) | دفع مكرر | ⛔ (مفيش كشف تلقائي — F-05) · 📝 (الإجراء) | دفع مرتين, اتخصم مرتين, تحويل مكرر, duplicate payment, حوّلت مرتين |
| [PAY-14](A3_PAY_PAYMENTS.md#pay-14) | مهلة مراجعة التحويل خلصت (إلغاء أوتوماتيك) | ⚙️ (شغّال بس لو الإعداد متظبط) | مهلة التحويل, MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES, إلغاء أوتوماتيك, R21, التحويل ماتراجعش |
| [PAY-15](A3_PAY_PAYMENTS.md#pay-15) | طلب قديم بطريقة «الدفع عند التوصيل» (PAY_AT_DELIVERY) | 🕓 | PAY_AT_DELIVERY, legacy, طريقة قديمة, LEGACY_PAY_AT_DELIVERY, التقفيل مش راكب |

## DLV — المندوبين والتوصيل (15)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [DLV-01](A4_DLV_DELIVERY.md#dlv-01) | إسناد الطلب لمندوب | ✅ ⚙️ (الأوتوماتيك حسب الإعداد) | إسناد, assign driver, مندوب, توزيع, dispatch, AUTOMATIC_DISPATCH_ENABLED, مُسند لمندوب |
| [DLV-02](A4_DLV_DELIVERY.md#dlv-02) | مفيش مندوب متاح | ✅ | مفيش مندوب, NO_ELIGIBLE_DRIVER, NO_DRIVER, no driver, AUTO_ASSIGN_DISABLED, زحمة |
| [DLV-03](A4_DLV_DELIVERY.md#dlv-03) | المندوب مش بيرد | ✅ | المندوب مش بيرد, DRIVER_NOT_RESPONDING, ACKNOWLEDGEMENT_OVERDUE, DRIVER_ACK_OVERDUE, ماأكدش, R16 |
| [DLV-04](A4_DLV_DELIVERY.md#dlv-04) | إعادة إسناد المندوب | ✅ | إعادة إسناد, reassign, تغيير المندوب, رجّع الطلب, R17, المندوب عايز يسيب الطلب |
| [DLV-05](A4_DLV_DELIVERY.md#dlv-05) | المندوب متأخر | ✅ | المندوب متأخر, الطلب مجاش, فين الطلب, driver late, الطلب اتأخر في الطريق |
| [DLV-06](A4_DLV_DELIVERY.md#dlv-06) | المندوب وصل والمتجر لسه بيحضّر | ✅ | المندوب مستني, الطلب مش جاهز, انتظار عند المحل, driver waiting, store still preparing |
| [DLV-07](A4_DLV_DELIVERY.md#dlv-07) | العميل مش بيرد | ✅ · ⏱️ (عدد المحاولات ووقت الانتظار معتمدين) | العميل مش بيرد, CUSTOMER_UNREACHABLE, مش عارف أوصل للعميل, التليفون مقفول, customer not answering |
| [DLV-08](A4_DLV_DELIVERY.md#dlv-08) | عنوان التوصيل غلط | ✅ (الملاحظة) · ⛔ (تعديل العنوان — F-03) | عنوان غلط, ADDRESS_NOT_FOUND, مش لاقي العنوان, اللوكيشن غلط, wrong address |
| [DLV-09](A4_DLV_DELIVERY.md#dlv-09) | العميل عايز يغيّر العنوان | ⛔ (F-03) · 📝 (التعامل) | تغيير العنوان, عنوان تاني, change address, ابعته لمكان تاني |
| [DLV-10](A4_DLV_DELIVERY.md#dlv-10) | العميل رفض الاستلام | ✅ (التسجيل) · 📝 (التكلفة على مين) | رفض الاستلام, CUSTOMER_REFUSED, مش عايز الطلب, رجّع الطلب, refused delivery |
| [DLV-11](A4_DLV_DELIVERY.md#dlv-11) | العميل رفض يدفع | ✅ (التسجيل) · 📝 (التعامل) | رفض الدفع, مش هدفع, refuses payment, خلاف على المبلغ عند الباب |
| [DLV-12](A4_DLV_DELIVERY.md#dlv-12) | فشل التوصيل (Failed Delivery) | ✅ · ⏳ (بعد الإصدار الجاي: زرار التشغيل لتسجيل الفشل F-07، والاسترداد اللي اتقرر ومااتنفذش مايختفيش F-47، وزرار المندوب بعد «في الطريق» بس F-48) · مفيش إعادة توصيل (مش مطلوبة) | فشل التوصيل, FAILED_DELIVERY, توصيل فاشل, التوصيلات الفاشلة, RESOLVED_NO_REFUND, REFUND_CUSTOMER, R36, تنفيذ الاسترداد, استرداد لم يُنفَّذ, الطلب اختفى |
| [DLV-13](A4_DLV_DELIVERY.md#dlv-13) | المندوب Offline / مشاكل الوردية | ✅ | DRIVER_OFFLINE, offline, وردية, shift, وقف طلبات جديدة, إنهاء الوردية, force end |
| [DLV-14](A4_DLV_DELIVERY.md#dlv-14) | المندوب وصل لحد الكاش | ⚙️ | حد الكاش, DRIVER_CASH_CAP_MINOR, DRIVER_CASH_WARNING_MINOR, كاش كتير مع المندوب, توريد |
| [DLV-15](A4_DLV_DELIVERY.md#dlv-15) | العميل دفع أكتر ومعهوش فكة (باقي النقد) | ✅ | فكة, باقي, مفيش فكة, cash remainder, الباقي للمحفظة, DRIVER_CASH_REMAINDER |

## REF — الإلغاء والاسترداد (12)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [REF-01](A5_REF_REFUNDS.md#ref-01) | إلغاء قبل ما المتجر يقبل | ✅ | إلغاء, قبل القبول, PENDING, لسه ماتقبلش, cancel before acceptance, عايز ألغي |
| [REF-02](A5_REF_REFUNDS.md#ref-02) | إلغاء أثناء التحضير | ✅ (الإلغاء مسموح) · 📝 (تعويض المتجر) | إلغاء أثناء التحضير, PREPARING, المحل بدأ يحضّر, cancel during preparation |
| [REF-03](A5_REF_REFUNDS.md#ref-03) | إلغاء بعد ما الطلب جهز | ✅ · 📝 (تعويض المتجر) | إلغاء بعد التجهيز, READY_FOR_PICKUP, الطلب جاهز وعايز ألغي |
| [REF-04](A5_REF_REFUNDS.md#ref-04) | إلغاء بعد إسناد المندوب | ✅ · 📝 (تعويض المندوب) | إلغاء بعد الإسناد, ASSIGNED_TO_DRIVER, OPS_CANCELLED_AFTER_ASSIGNMENT, المندوب في الطريق للمحل |
| [REF-05](A5_REF_REFUNDS.md#ref-05) | إلغاء بعد ما المندوب استلم | ✅ (ممنوع في السيستم) | إلغاء بعد الاستلام, PICKED_UP, ON_THE_WAY, الطلب في الطريق وعايز ألغي |
| [REF-06](A5_REF_REFUNDS.md#ref-06) | إلغاء جزء من الطلب | ✅ (عن طريق رفض جزء أو منتج ناقص) · ⛔ (العميل يلغي جزء بنفسه) | إلغاء جزء, partial cancellation, جزء متجر اتلغى, شيل منتج, segment cancelled |
| [REF-07](A5_REF_REFUNDS.md#ref-07) | الاسترداد للمحفظة | ✅ | استرداد محفظة, wallet refund, ORDER_REFUND, الفلوس رجعت المحفظة |
| [REF-08](A5_REF_REFUNDS.md#ref-08) | استرداد التحويل اليدوي | ✅ | استرداد تحويل, refund transfer, طلبات الاسترداد, تأكيد الاسترداد, إثبات الاسترداد, Mark as sent, MANUAL_TRANSFER_REFUND_RECORDED |
| [REF-09](A5_REF_REFUNDS.md#ref-09) | استرداد لطلب مدفوع بأكتر من طريقة | ✅ | استرداد مختلط, محفظة وتحويل, waterfall, ترتيب الاسترداد, multiple payment methods |
| [REF-10](A5_REF_REFUNDS.md#ref-10) | رجوع رصيد هاتلي | ✅ | رجوع رصيد هاتلي, credit restoration, الرصيد مارجعش, Hatly credit refund |
| [REF-11](A5_REF_REFUNDS.md#ref-11) | تعويض المتجر | ⛔ (مفيش قيد في السيستم — F-02) · 📝 | تعويض المتجر, store compensation, المحل حضّر والعميل لغى, خسارة المتجر |
| [REF-12](A5_REF_REFUNDS.md#ref-12) | تعويض المندوب | ⛔ (F-02) · 📝 | تعويض المندوب, driver compensation, مشوار على الفاضي, المندوب راح والطلب اتلغى |

## PRM — العروض والخصومات (8)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [PRM-01](A6_PRM_PROMOTIONS.md#prm-01) | كود الخصم مش شغّال | ✅ | كوبون, promo code, الكود مش شغال, PROMO_NOT_FOUND, PROMO_EXPIRED, PROMO_MIN_SUBTOTAL, خصم |
| [PRM-02](A6_PRM_PROMOTIONS.md#prm-02) | الخصم الأوتوماتيك ماتطبقش | ✅ | خصم أوتوماتيك, عرض المتجر, الخصم مانزلش, automatic discount, offer not applied |
| [PRM-03](A6_PRM_PROMOTIONS.md#prm-03) | القسيمة (Voucher) مش شغّالة | ✅ | قسيمة, voucher, QR, القسيمة مش شغالة, 15 دقيقة |
| [PRM-04](A6_PRM_PROMOTIONS.md#prm-04) | القسيمة منتهية | ✅ | قسيمة منتهية, expired voucher, خلصت مدتها, PROMO_EXPIRED |
| [PRM-05](A6_PRM_PROMOTIONS.md#prm-05) | رصيد هاتلي مش ظاهر | ✅ | رصيد هاتلي مش ظاهر, credit missing, قسائمي فاضية, الرصيد اختفى |
| [PRM-06](A6_PRM_PROMOTIONS.md#prm-06) | عرض المتجر مش متاح | ✅ | عرض المتجر, store offer, العرض اختفى, العرض مش ظاهر |
| [PRM-07](A6_PRM_PROMOTIONS.md#prm-07) | عرض الفلاش خلص | ✅ | فلاش, flash sale, PROMO_JUST_RAN_OUT, PROMO_BUDGET_EXHAUSTED, العرض خلص وانا بدفع |
| [PRM-08](A6_PRM_PROMOTIONS.md#prm-08) | تجميع أكتر من عرض | ✅ | تجميع عروض, combine offers, عرضين, PROMO_NOT_COMBINABLE, COUPON_CONFLICTS_WITH_OFFER |

## CS — خدمة العملاء والشكاوى (10)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [CS-01](A7_CS_SUPPORT.md#cs-01) | منتج ناقص في الطلب | ⛔ (مفيش موديول) · 📝 (الحل المالي) | منتج ناقص, ناقص حاجة, missing item, مااستلمتش, الطلب مش كامل |
| [CS-02](A7_CS_SUPPORT.md#cs-02) | منتج غلط | ⛔ · 📝 | منتج غلط, wrong item, جالي حاجة تانية, مش ده اللي طلبته |
| [CS-03](A7_CS_SUPPORT.md#cs-03) | منتج تالف | ⛔ · 📝 | تالف, مكسور, damaged, اتكسر, اتدلق, اتبهدل في الطريق |
| [CS-04](A7_CS_SUPPORT.md#cs-04) | شكوى من جودة الأكل | ⛔ · 📝 | الأكل وحش, بارد, جودة, food quality, بايظ, ريحته, تسمم |
| [CS-05](A7_CS_SUPPORT.md#cs-05) | شكوى من المندوب | ⛔ · 📝 | شكوى مندوب, المندوب قليل الأدب, driver complaint, المندوب اتأخر, سلوك |
| [CS-06](A7_CS_SUPPORT.md#cs-06) | شكوى من المتجر | ⛔ · 📝 | شكوى متجر, store complaint, المحل, سوء معاملة, أسعار المحل |
| [CS-07](A7_CS_SUPPORT.md#cs-07) | مشكلة في المحفظة | ✅ (السجل والتعديل) · ⛔ (شحن/تحويل رصيد) | محفظة, رصيد غلط, الفلوس مارجعتش, wallet issue, رصيد ناقص, شحن المحفظة, تحويل رصيد |
| [CS-08](A7_CS_SUPPORT.md#cs-08) | مشكلة في التطبيق | ✅ (التصعيد للدعم الفني) | التطبيق واقع, app issue, مش عارف أطلب, error, مش بيفتح, تحديث, PROMO_APP_UPDATE_REQUIRED |
| [CS-09](A7_CS_SUPPORT.md#cs-09) | العميل طالب تعويض | ✅ (أداة تعديل المحفظة) · 📝 (سياسة التعويض مش معتمدة — F-02) | تعويض, compensation, عايز فلوسي, عايز خصم, عايز هدية, goodwill |
| [CS-10](A7_CS_SUPPORT.md#cs-10) | العميل مش راضي وعايز يكلّم مسؤول | ✅ (ملاحظات الطلب، وزرار «تصعيد» للاستثناءات) · ⛔ (مفيش موديول شكاوى — F-01) | عايز أكلم مدير, مسؤول, مشرف, الشكوى ماتحلتش, مش راضي, تصعيد, escalate |

## FIN — العمليات المالية (10)

| الرقم | السيناريو | الحالة | كلمات البحث |
|---|---|---|---|
| [FIN-01](A8_FIN_FINANCE.md#fin-01) | المستحق للمتجر وعليه | ✅ | مستحق المتجر, vendor payable, عمولة المتجر, تقفيل المتجر, كشف المتجر, R32 |
| [FIN-02](A8_FIN_FINANCE.md#fin-02) | المبلغ المطلوب من العميل | ✅ | المطلوب من العميل, collection amount, المبلغ اللي يتحصّل, إجمالي الطلب, الفاتورة |
| [FIN-03](A8_FIN_FINANCE.md#fin-03) | خصم على حساب هاتلي | ✅ | خصم هاتلي, Hatly-funded, HATLY_FUNDED_OFFER_DISCOUNT_RECORDED, هاتلي بتدفع الخصم |
| [FIN-04](A8_FIN_FINANCE.md#fin-04) | خصم على حساب المتجر | ✅ | خصم المتجر, store-funded, خصم على حساب المتجر عند الاستلام |
| [FIN-05](A8_FIN_FINANCE.md#fin-05) | خصم مشترك | ✅ | خصم مشترك, shared discount, نسبة المتجر في الخصم |
| [FIN-06](A8_FIN_FINANCE.md#fin-06) | حساب استرداد العميل | ✅ | حساب الاسترداد, refund calculation, كام يرجع, الفرق, waterfall |
| [FIN-07](A8_FIN_FINANCE.md#fin-07) | التسوية المالية للمندوب | ✅ | تسوية المندوب, تقفيل المندوب, courier settlement, صافي المندوب, أجر المندوب, عمولة المندوب |
| [FIN-08](A8_FIN_FINANCE.md#fin-08) | تقفيل وردية المندوب | ✅ | تقفيل الوردية, close shift, العهدة, توريد الكاش, المندوبون اليوم, تسليم عهدة |
| [FIN-09](A8_FIN_FINANCE.md#fin-09) | مراجعة «باقي النقد» (فكة العميل للمحفظة) | ✅ | باقي النقد, cash remainder, الفكة, الباقي للمحفظة, DRIVER_CASH_REMAINDER |
| [FIN-10](A8_FIN_FINANCE.md#fin-10) | عُهدة المندوب وسلف الموظفين | ✅ | عهدة, سلفة, loan, allowance, cash float, سلف الموظفين |

